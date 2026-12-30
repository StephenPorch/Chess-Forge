import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_PUZZLES = path.join(ROOT, 'public', 'data', 'puzzles.json');
const OUT_ENDGAME_POOL = path.join(ROOT, 'scripts', '_endgame_candidates.json');

const KEY_THEMES = new Set([
  'fork',
  'pin',
  'skewer',
  'discoveredAttack',
  'doubleCheck',
  'deflection',
  'attraction',
  'clearance',
  'interference',
  'backRankMate',
  'smotheredMate',
  'mateIn1',
  'mateIn2',
  'mateIn3',
  'sacrifice',
  'hangingPiece',
  'trappedPiece',
  'xRayAttack',
  'endgame',
  'promotion',
  'quietMove',
  'zugzwang',
  'underPromotion',
  'exposedKing',
  'kingsideAttack',
]);

const RATING_BUCKETS = [
  { id: '800-1100', min: 700, max: 1099, target: 460 },
  { id: '1100-1400', min: 1100, max: 1399, target: 500 },
  { id: '1400-1700', min: 1400, max: 1699, target: 520 },
  { id: '1700-2000', min: 1700, max: 1999, target: 480 },
  { id: '2000-2250', min: 2000, max: 2300, target: 440 },
];

function validatePuzzle(fen, movesStr) {
  const uciList = movesStr.trim().split(/\s+/).filter(Boolean);
  if (uciList.length < 2 || uciList.length % 2 !== 0) return null;
  try {
    const c = new Chess(fen);
    for (const uci of uciList) {
      const mv = c.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (!mv) return null;
    }
    return uciList;
  } catch {
    return null;
  }
}

async function fetchBatch(offset, length = 100) {
  const url = `https://datasets-server.huggingface.co/rows?dataset=Lichess%2Fchess-puzzles&config=default&split=train&offset=${offset}&length=${length}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url);
      if (res.status === 429) {
        await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      return (json.rows ?? []).map((x) => x.row);
    } catch (e) {
      if (attempt === 2) throw e;
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  return [];
}

async function main() {
  const buckets = new Map(RATING_BUCKETS.map((b) => [b.id, []]));
  const seenIds = new Set();
  const endgameCandidates = [];

  // Fetch batches with gentle concurrency (5 at a time) across staggered offsets to sample widely
  const BATCH_COUNT = 95; // 9,500 real CC0 Lichess rows
  const CONCURRENCY = 5;
  let fetchedRows = 0;
  let accepted = 0;

  for (let start = 0; start < BATCH_COUNT; start += CONCURRENCY) {
    const offsets = [];
    for (let j = 0; j < CONCURRENCY && start + j < BATCH_COUNT; j++) {
      // Spread offsets slightly across the dataset for wide diversity
      offsets.push((start + j) * 250);
    }

    const results = await Promise.all(offsets.map((off) => fetchBatch(off, 100)));
    for (const rows of results) {
      fetchedRows += rows.length;
      for (const row of rows) {
        if (!row || !row.PuzzleId || seenIds.has(row.PuzzleId)) continue;
        if ((row.Popularity ?? 0) < 82 || (row.NbPlays ?? 0) < 200) continue;

        const themes = (Array.isArray(row.Themes) ? row.Themes : String(row.Themes ?? '').split(/\s+/))
          .filter((t) => KEY_THEMES.has(t));
        if (themes.length === 0) continue;

        const rating = Number(row.Rating);
        const bucket = RATING_BUCKETS.find((b) => rating >= b.min && rating <= b.max);
        if (!bucket) continue;

        const list = buckets.get(bucket.id);
        const needForBucket = list.length < bucket.target;
        const isEndgameStudyCand =
          themes.includes('endgame') &&
          rating >= 1450 &&
          rating <= 2350 &&
          (themes.includes('zugzwang') ||
            themes.includes('promotion') ||
            themes.includes('underPromotion') ||
            themes.includes('quietMove') ||
            themes.includes('sacrifice')) &&
          endgameCandidates.length < 60;

        if (!needForBucket && !isEndgameStudyCand) continue;

        const validMoves = validatePuzzle(row.FEN, row.Moves);
        if (!validMoves) continue;

        seenIds.add(row.PuzzleId);
        // Compact tuple: [id, fen, movesStr, rating, themes]
        const tuple = [row.PuzzleId, row.FEN, validMoves.join(' '), rating, themes];

        if (needForBucket) {
          list.push(tuple);
          accepted++;
        }
        if (isEndgameStudyCand && validMoves.length >= 4) {
          endgameCandidates.push({
            id: row.PuzzleId,
            fen: row.FEN,
            moves: validMoves,
            rating,
            themes,
          });
        }
      }
    }

    const allFull = RATING_BUCKETS.every((b) => buckets.get(b.id).length >= b.target);
    if (allFull && endgameCandidates.length >= 40) break;
  }

  const allPuzzles = [];
  const themeCounts = {};
  for (const b of RATING_BUCKETS) {
    const arr = buckets.get(b.id);
    console.log(`  Bucket ${b.id}: ${arr.length}/${b.target}`);
    for (const p of arr) {
      allPuzzles.push(p);
      for (const t of p[4]) themeCounts[t] = (themeCounts[t] ?? 0) + 1;
    }
  }

  await fs.mkdir(path.dirname(OUT_PUZZLES), { recursive: true });
  await fs.writeFile(OUT_PUZZLES, JSON.stringify(allPuzzles), 'utf8');
  await fs.writeFile(OUT_ENDGAME_POOL, JSON.stringify(endgameCandidates, null, 2), 'utf8');

  const stat = await fs.stat(OUT_PUZZLES);
  console.log(`\nFetched ${fetchedRows} CC0 rows -> saved ${allPuzzles.length} verified puzzles (${(stat.size / 1024).toFixed(1)} KB)`);
  console.log(`Endgame study candidates captured: ${endgameCandidates.length}`);
  console.log('Top themes:', Object.entries(themeCounts).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, v]) => `${k}:${v}`).join(', '));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
