import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { parseMultiPgn, splitMultiPgn } from '../src/chess/pgnParser.ts';
import { setEcoDictionaryForTests } from '../src/chess/eco.ts';
import { buildOpponentProfile, matchPlayerName } from '../src/engine/styleProfiler.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'public', 'data', 'legends.json');

const LEGENDS = [
  {
    id: 'legend_tal',
    name: 'Михаил Таль',
    playerMatchName: 'Tal',
    subtitle: '8-й чемпион мира · «Волшебник из Риги»',
    avatarBadge: 'МТ',
    eraOrRating: '1957–1992 · ~2705',
    url: 'https://www.pgnmentor.com/players/Tal.zip',
    estimatedElo: 2705,
  },
  {
    id: 'legend_petrosian',
    name: 'Тигран Петросян',
    playerMatchName: 'Petrosian',
    subtitle: '9-й чемпион мира · «Железный Тигран»',
    avatarBadge: 'ТП',
    eraOrRating: '1951–1984 · ~2645',
    url: 'https://www.pgnmentor.com/players/Petrosian.zip',
    estimatedElo: 2645,
  },
  {
    id: 'legend_fischer',
    name: 'Роберт Фишер',
    playerMatchName: 'Fischer',
    subtitle: '11-й чемпион мира · Кристальная точность',
    avatarBadge: 'РФ',
    eraOrRating: '1956–1972 · ~2785',
    url: 'https://www.pgnmentor.com/players/Fischer.zip',
    estimatedElo: 2785,
  },
  {
    id: 'legend_capablanca',
    name: 'Хосе Рауль Капабланка',
    playerMatchName: 'Capablanca',
    subtitle: '3-й чемпион мира · «Шахматный автомат»',
    avatarBadge: 'ХК',
    eraOrRating: '1909–1939 · ~2725',
    url: 'https://www.pgnmentor.com/players/Capablanca.zip',
    estimatedElo: 2725,
  },
  {
    id: 'legend_kasparov',
    name: 'Гарри Каспаров',
    playerMatchName: 'Kasparov',
    subtitle: '13-й чемпион мира · Динамика и дебютная мощь',
    avatarBadge: 'ГК',
    eraOrRating: '1979–2005 · ~2851',
    url: 'https://www.pgnmentor.com/players/Kasparov.zip',
    estimatedElo: 2851,
  },
  {
    id: 'legend_carlsen',
    name: 'Магнус Карлсен',
    playerMatchName: 'Carlsen',
    subtitle: '16-й чемпион мира · Универсал и эндшпиль',
    avatarBadge: 'МК',
    eraOrRating: '2004–2026 · ~2882',
    url: 'https://www.pgnmentor.com/players/Carlsen.zip',
    estimatedElo: 2882,
  },
];

async function downloadAndUnzipPgn(url, slug) {
  const tmpDir = path.join(os.tmpdir(), `cf_legends_${slug}`);
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
  const zipPath = path.join(tmpDir, `${slug}.zip`);

  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed ${url}: ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.writeFile(zipPath, buf);

  // Extract via PowerShell Expand-Archive (Windows native)
  execFileSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Expand-Archive -Path '${zipPath}' -DestinationPath '${tmpDir}' -Force`,
  ]);

  const files = await fs.readdir(tmpDir);
  const pgnFile = files.find((f) => f.toLowerCase().endsWith('.pgn'));
  if (!pgnFile) throw new Error(`No .pgn inside ${url}`);
  const content = await fs.readFile(path.join(tmpDir, pgnFile), 'latin1');
  await fs.rm(tmpDir, { recursive: true, force: true });
  return content;
}

async function main() {
  const ecoRaw = await fs.readFile(path.join(ROOT, 'public', 'data', 'eco.json'), 'utf8');
  setEcoDictionaryForTests(JSON.parse(ecoRaw));

  const output = [];

  for (const leg of LEGENDS) {
    console.log(`Downloading ${leg.name} from ${leg.url}...`);
    const rawPgn = await downloadAndUnzipPgn(leg.url, leg.id);
    const chunks = splitMultiPgn(rawPgn);
    console.log(`  Total raw games: ${chunks.length}`);

    // Sample evenly across the legend's career: 30 White + 30 Black valid games (>= 24 plies)
    const step = Math.max(1, Math.floor(chunks.length / 240));
    const whiteGames = [];
    const blackGames = [];

    for (let i = 0; i < chunks.length && (whiteGames.length < 30 || blackGames.length < 30); i += step) {
      const parsed = parseMultiPgn(chunks[i], 'legend');
      const g = parsed[0];
      if (!g || g.mainlineIds.length < 25 || g.mainlineIds.length > 150) continue;
      const isW = matchPlayerName(g.white, leg.playerMatchName);
      const isB = matchPlayerName(g.black, leg.playerMatchName);
      if (isW && !isB && whiteGames.length < 30) {
        whiteGames.push(g);
      } else if (isB && !isW && blackGames.length < 30) {
        blackGames.push(g);
      }
    }

    const selected = [...whiteGames, ...blackGames];
    const profile = buildOpponentProfile(selected, {
      id: leg.id,
      name: leg.name,
      playerMatchName: leg.playerMatchName,
      subtitle: leg.subtitle,
      isLegend: true,
      avatarBadge: leg.avatarBadge,
      eraOrRating: leg.eraOrRating,
    });
    profile.estimatedElo = leg.estimatedElo;

    // Compact the stored opening book to positions with count >= 2 or ply <= 10 (keeps JSON lean & fast)
    const trimBook = (book) => {
      const res = {};
      for (const [k, entries] of Object.entries(book)) {
        const total = entries.reduce((s, e) => s + e.count, 0);
        if (total >= 2) res[k] = entries;
      }
      // Keep starting position always
      const startKey = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';
      if (book[startKey]) res[startKey] = book[startKey];
      return res;
    };
    profile.openingBookWhite = trimBook(profile.openingBookWhite);
    profile.openingBookBlack = trimBook(profile.openingBookBlack);

    // Store compact sample PGNs (6 showcase games per legend) so user can open/inspect/scan them anytime
    const samplePgns = [...whiteGames.slice(0, 3), ...blackGames.slice(0, 3)].map((g) => g.rawPgn);

    console.log(
      `  Built ${leg.name}: ${selected.length} games | DNA: agg=${profile.styleDna.aggression} trd=${profile.styleDna.trades} rsk=${profile.styleDna.tacticalRisk} pos=${profile.styleDna.positional} wid=${profile.styleDna.repertoireWidth} end=${profile.styleDna.endgameStability} | ${profile.styleArchetype}`
    );

    output.push({
      profile,
      samplePgns,
    });
  }

  await fs.writeFile(OUT_FILE, JSON.stringify(output), 'utf8');
  const stat = await fs.stat(OUT_FILE);
  console.log(`\nSaved ${output.length} legends -> ${OUT_FILE} (${(stat.size / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
