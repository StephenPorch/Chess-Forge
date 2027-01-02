import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  addMoveToGame,
  createEmptyGame,
  exportGameToPgn,
  parseMultiPgn,
  parsePgnComment,
  splitMultiPgn,
} from '../src/chess/pgnParser.ts';
import { createWakeLockController } from '../src/utils/useWakeLock.ts';
import {
  computeMaterialBalance,
  computeSquareControl,
  detectMoveMotifs,
  findHangingPieces,
} from '../src/chess/boardAnalysis.ts';
import { lookupEcoSync, setEcoDictionaryForTests } from '../src/chess/eco.ts';
import { classifyAndExplainMove } from '../src/engine/explainer.ts';
import {
  buildOpponentProfile,
  extractPlayerCandidates,
  matchPlayerName,
} from '../src/engine/styleProfiler.ts';
import {
  evaluateUserAntiMove,
  getOpponentPreparedBranches,
  pickOpponentOpeningMove,
  rankAntiOpeningCandidates,
  trimOpeningLineToEco,
} from '../src/engine/antiOpening.ts';
import { selectMimicryMoveFromCandidates } from '../src/engine/mimicryEngine.ts';
import { StockfishClient, parseInfoLine } from '../src/engine/stockfishClient.ts';
import {
  createSrsCard,
  formatIntervalRu,
  isCardDue,
  reviewSrsCard,
} from '../src/training/srs.ts';
import { pickAdaptivePuzzle, updatePuzzleRating } from '../src/training/rating.ts';
import {
  createWoodpeckerSet,
  formatDurationRu,
  recordWoodpeckerAttempt,
  sanitizeWoodpeckerSet,
  startNextWoodpeckerCycle,
} from '../src/training/woodpecker.ts';
import { extractBlunderPuzzlesFromGame } from '../src/training/blunderConverter.ts';
import {
  askLlmCoach,
  buildGroundedPositionPrompt,
  buildGroundedScoutingPrompt,
  validateOpenAiBaseUrl,
} from '../src/engine/llmCoach.ts';
import { computeUserSkillSummary } from '../src/training/skillRadar.ts';
import {
  buildDailyQuestPlan,
  computeDailyStreak,
  getLocalDateKey,
  getRankBySkillScore,
  getWeekActivityChain,
  recordDailyActivity,
} from '../src/training/dailyQuest.ts';
import {
  APP_CACHE_NAME,
  DEFAULT_PREFERENCES,
  DEFAULT_TRAINING_PROFILE,
  buildBackupPayload,
  validateBackupSnapshot,
} from '../src/storage/db.ts';
import {
  clearExternalImportCache,
  getGameDedupeKey,
  importExternalGames,
  mergeGamesWithoutDuplicates,
  normalizeExternalUsername,
} from '../src/storage/externalImport.ts';
import { evalToWinPercent, formatEval, formatSan } from '../src/utils/notation.ts';
import { getUiPaletteMeta, isValidUiPalette, resolveThemeColor } from '../src/utils/theme.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('splitMultiPgn separates multiple games and ignores tags in comments', () => {
  const raw = `[Event "Game 1"]
[White "A"]
[Black "B"]

1. e4 e5 { [Tag "Fake"] comment } 2. Nf3 Nc6 1-0

[Event "Game 2"]
[White "C"]
[Black "D"]

1. d4 d5 2. c4 e6 1/2-1/2`;

  const chunks = splitMultiPgn(raw);
  assert.equal(chunks.length, 2);
  const games = parseMultiPgn(raw);
  assert.equal(games.length, 2);
  assert.equal(games[0].white, 'A');
  assert.equal(games[0].mainlineIds.length, 5); // root + 4 plies
  assert.equal(games[1].white, 'C');
  assert.equal(games[1].result, '1/2-1/2');
});

test('parseMultiPgn preserves recursive variations, comments, NAGs, [%cal] and [%csl]', () => {
  const pgn = `[Event "Opera"]
[White "Morphy"]
[Black "Allies"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 { [%cal Gg4f3,Rd4e5] [%csl Re5] Ранняя связка } 4. dxe5 Bxf3 (4... dxe5 5. Qxd8+ Kxd8 6. Nxe5 { Лишняя пешка }) 5. Qxf3! dxe5 1-0`;

  const [game] = parseMultiPgn(pgn);
  assert.ok(game);
  // Check ply 6 (Bg4) has arrows, circles, cleaned comment
  const bg4 = game.nodes[game.mainlineIds[6]];
  assert.equal(bg4.san, 'Bg4');
  assert.equal(bg4.arrows.length, 2);
  assert.equal(bg4.arrows[0].from, 'g4');
  assert.equal(bg4.arrows[0].to, 'f3');
  assert.equal(bg4.circles.length, 1);
  assert.equal(bg4.circles[0].square, 'e5');
  assert.equal(bg4.comment, 'Ранняя связка');

  // Check dxe5 (ply 7) has 2 children: mainline Bxf3 and variation dxe5
  const dxe5 = game.nodes[game.mainlineIds[7]];
  assert.equal(dxe5.children.length, 2);
  const mainChild = game.nodes[dxe5.children[0]];
  const varChild = game.nodes[dxe5.children[1]];
  assert.equal(mainChild.san, 'Bxf3');
  assert.equal(varChild.san, 'dxe5');

  // Check inline glyph ! parsed as NAG 1 on Qxf3
  const qxf3 = game.nodes[game.mainlineIds[9]];
  assert.equal(qxf3.san, 'Qxf3');
  assert.deepEqual(qxf3.nags, [1]);

  // Round-trip export -> re-parse preserves mainline & variation
  const exported = exportGameToPgn(game);
  const [reparsed] = parseMultiPgn(exported);
  assert.equal(reparsed.mainlineIds.length, game.mainlineIds.length);
  assert.equal(reparsed.nodes[reparsed.mainlineIds[7]].children.length, 2);
});

test('parseMultiPgn supports bare Russian SAN moves and raw FEN strings', () => {
  const [ruGame] = parseMultiPgn('1. e4 e5 2. Кf3 Кc6 3. Сb5 a6');
  assert.ok(ruGame);
  assert.equal(ruGame.mainlineIds.length, 7);
  assert.equal(ruGame.nodes[ruGame.mainlineIds[3]].san, 'Nf3');
  assert.equal(ruGame.nodes[ruGame.mainlineIds[5]].san, 'Bb5');

  const fen = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
  const [fenGame] = parseMultiPgn(fen);
  assert.ok(fenGame);
  assert.equal(fenGame.initialFen, fen);
});

test('addMoveToGame deduplicates existing moves and branches cleanly', () => {
  let g = createEmptyGame();
  const r1 = addMoveToGame(g, g.rootId, 'e2', 'e4');
  assert.ok(r1);
  g = r1.game;
  const r1Dup = addMoveToGame(g, g.rootId, 'e2', 'e4');
  assert.ok(r1Dup);
  assert.equal(r1Dup.newNodeId, r1.newNodeId);

  const r2 = addMoveToGame(g, g.rootId, 'd2', 'd4');
  assert.ok(r2);
  assert.equal(r2.game.nodes[g.rootId].children.length, 2);
});

test('boardAnalysis detects hanging pieces, square control, material and motifs', () => {
  // After 1. e4 e5 2. Qh5 a6, e5 pawn is undefended and attacked by Qh5
  const fenUndef = 'rnbqkbnr/1ppp1ppp/p7/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 0 3';
  const hanging = findHangingPieces(fenUndef);
  const e5 = hanging.find((h) => h.square === 'e5');
  assert.ok(e5, 'e5 pawn should be detected as hanging/undefended');
  assert.equal(e5.severity, 'undefended');

  // After 1. e4 e5 2. Qh5 Nc6, e5 is defended by Nc6 -> not hanging
  const fenDef = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/4P3/8/PPPP1PPP/RNB1KBNR w KQkq - 2 3';
  assert.equal(findHangingPieces(fenDef).find((h) => h.square === 'e5'), undefined);

  const ctrl = computeSquareControl(fenUndef);
  assert.equal(ctrl['e5'].whiteAttackers, 1);
  assert.equal(ctrl['e5'].blackAttackers, 0);

  // Knight fork on c7 attacking Ra8 and Ke8
  const beforeFork = 'r3k3/ppp2ppp/8/1N6/8/8/PPPPPPPP/R3K2R w KQq - 0 1';
  const afterFork = 'r3k3/ppN2ppp/8/8/8/8/PPPPPPPP/R3K2R b KQq - 1 1';
  const motifs = detectMoveMotifs(beforeFork, 'b5c7', afterFork);
  assert.ok(motifs.includes('Вилка / двойной удар'), `Expected fork motif, got ${motifs}`);
  assert.ok(motifs.includes('Шах'));

  const mat = computeMaterialBalance('4k3/8/8/8/8/8/4Q3/4K3 w - - 0 1');
  assert.equal(mat.diff, 9);
});

test('explainer classifies blunders and generates factual Russian reasons', () => {
  // Blunder leaving knight undefended on e5 (actually white plays Na4? or Nd5? Let's test blunder drop + hanging piece)
  const [g] = parseMultiPgn('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Nxe4 6. Re1 d5 7. d3 Nc5');
  const node = g.nodes[g.mainlineIds[5]]; // Bb5
  const out = classifyAndExplainMove({
    node,
    evalBeforeCp: 35,
    evalAfterCp: -320,
    bestMoveUci: 'f1c4',
    bestMoveSan: 'Bc4',
  });
  assert.equal(out.classification, 'blunder');
  assert.ok(out.cpLoss >= 300);
  assert.ok(out.explanation.includes('Bc4'));
});

test('notation formatting & eval curves work across figurine, ru, and en modes', () => {
  assert.equal(formatSan('Nf3+', 'figurine', 'w'), '♘f3+');
  assert.equal(formatSan('Nf3+', 'figurine', 'b'), '♞f3+');
  assert.equal(formatSan('Nf3+', 'ru', 'w'), 'Кf3+');
  assert.equal(formatSan('Bxc6=Q', 'ru', 'w'), 'Сxc6=Ф');
  assert.equal(formatSan('O-O', 'ru', 'w'), 'O-O');
  assert.equal(formatEval(145), '+1.5');
  assert.equal(formatEval(undefined, -3), '-M3');
  assert.ok(evalToWinPercent(0) === 50);
  assert.ok(evalToWinPercent(500) > 80);
  assert.ok(evalToWinPercent(undefined, 1) === 100);
});

test('compiled public/data/eco.json loads cleanly and identifies Sicilian Najdorf & Italian Game', async () => {
  const raw = await fs.readFile(path.join(ROOT, 'public', 'data', 'eco.json'), 'utf8');
  const dict = JSON.parse(raw);
  const count = Object.keys(dict).length;
  assert.ok(count > 3500, `Expected >3500 ECO lines, got ${count}`);
  setEcoDictionaryForTests(dict);

  const [sic] = parseMultiPgn('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6');
  const hit = lookupEcoSync(sic.nodes[sic.mainlineIds[sic.mainlineIds.length - 1]].fen, 10);
  assert.ok(hit, 'Najdorf should match ECO');
  assert.equal(hit.code, 'B90');
  assert.ok(hit.ruName?.includes('Сицилианская защита'));

  const cmt = parsePgnComment('[%clk 0:03:00] [%cal Ge2e4] Хороший ход');
  assert.equal(cmt.text, 'Хороший ход');
  assert.equal(cmt.arrows.length, 1);
});

test('legends.json loads 6 World Champions with authentic books & distinct Style DNA', async () => {
  const raw = await fs.readFile(path.join(ROOT, 'public', 'data', 'legends.json'), 'utf8');
  const legends = JSON.parse(raw);
  assert.equal(legends.length, 6);

  const byId = Object.fromEntries(legends.map((l) => [l.profile.id, l.profile]));
  const tal = byId['legend_tal'];
  const petrosian = byId['legend_petrosian'];
  const capablanca = byId['legend_capablanca'];
  const carlsen = byId['legend_carlsen'];
  const fischer = byId['legend_fischer'];

  assert.equal(tal.sourceGamesCount, 60);
  assert.ok(
    tal.styleDna.tacticalRisk - petrosian.styleDna.tacticalRisk >= 25,
    `Tal risk (${tal.styleDna.tacticalRisk}) should vastly exceed Petrosian (${petrosian.styleDna.tacticalRisk})`
  );
  assert.ok(
    tal.styleDna.aggression > petrosian.styleDna.aggression,
    `Tal aggression (${tal.styleDna.aggression}) should exceed Petrosian (${petrosian.styleDna.aggression})`
  );
  assert.ok(
    capablanca.styleDna.trades > petrosian.styleDna.trades,
    `Capablanca trades (${capablanca.styleDna.trades}) should exceed Petrosian (${petrosian.styleDna.trades})`
  );
  assert.ok(
    carlsen.styleDna.repertoireWidth > fischer.styleDna.repertoireWidth,
    `Carlsen repertoireWidth (${carlsen.styleDna.repertoireWidth}) should exceed Fischer (${fischer.styleDna.repertoireWidth})`
  );

  // Verify every legend's showcase sample PGNs parse cleanly
  for (const item of legends) {
    assert.ok(item.samplePgns.length >= 4);
    const parsed = parseMultiPgn(item.samplePgns.join('\n\n'), 'legend');
    assert.equal(parsed.length, item.samplePgns.length);
  }
});

test('MimicryEngine measurably diverges between Tal and Capablanca/Petrosian on identical candidates', async () => {
  const raw = await fs.readFile(path.join(ROOT, 'public', 'data', 'legends.json'), 'utf8');
  const legends = JSON.parse(raw);
  const byId = Object.fromEntries(legends.map((l) => [l.profile.id, l.profile]));
  const tal = byId['legend_tal'];
  const capablanca = byId['legend_capablanca'];

  // 1. Opening book lookup from starting position -> Tal & Fischer prefer 1. e4
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const talBook = selectMimicryMoveFromCandidates(startFen, [], tal, { deterministic: true });
  assert.equal(talBook.reasonKind, 'book');
  assert.ok(talBook.bookFrequencyPct && talBook.bookFrequencyPct > 0);

  // 2. Middlegame position with two roughly equal candidates:
  // Queen trade (Qxd8+) vs aggressive king-check / attacking knight jump (Ng5 or Qh5)
  // Position: White Qe2, Bd3, Nf3, O-O vs Black Qe7, Be7, Nf6, O-O, queens facing on e-file
  const midFen = 'r1b2rk1/ppp1qppp/2n2n2/3pp3/4P3/3B1N2/PPP1QPPP/RNB2RK1 w - - 0 9';
  const candidates = [
    // Equal/simplifying central capture / queen line vs attacking check/thrust
    { uci: 'e4d5', san: 'exd5', scoreCp: 25, pvSan: ['exd5', 'Nxd5'] },
    { uci: 'f3g5', san: 'Ng5', scoreCp: 15, pvSan: ['Ng5', 'h6'] },
    { uci: 'e2e7', san: 'Qxe7', scoreCp: 20, pvSan: ['Qxe7', 'Nxe7'] }, // Wait: let's use legal queen trade position!
  ];
  // Open e-file & b1-h7 diagonal so Qxe7, Bxh7+, and c3 are all 100% legal:
  const queenDuelFen = 'r1b2rk1/ppp1qppp/2n2n2/8/3P4/3B1N2/PPP2PPP/RNB1QRK1 w - - 0 10';
  const duelCands = [
    { uci: 'e1e7', san: 'Qxe7', scoreCp: 22, pvSan: ['Qxe7', 'Nxe7'] }, // Queen trade!
    { uci: 'c2c3', san: 'c3', scoreCp: 20, pvSan: ['c3', 'Re8'] }, // Quiet positional consolidation
    { uci: 'd3h7', san: 'Bxh7+', scoreCp: 10, pvSan: ['Bxh7+', 'Kxh7'] }, // Sharp Greek Gift check/sacrifice!
  ];
  const petrosian = byId['legend_petrosian'];
  void midFen;
  void candidates;

  const talPick = selectMimicryMoveFromCandidates(queenDuelFen, duelCands, tal, {
    deterministic: true,
    eloOverride: 1800,
  });
  const capaPick = selectMimicryMoveFromCandidates(queenDuelFen, duelCands, capablanca, {
    deterministic: true,
    eloOverride: 1800,
  });
  const petroPick = selectMimicryMoveFromCandidates(queenDuelFen, duelCands, petrosian, {
    deterministic: true,
    eloOverride: 1800,
  });

  assert.equal(talPick.san, 'Bxh7+', `Expected Tal to pick aggressive sacrifice Bxh7+, got ${talPick.san}`);
  assert.equal(capaPick.san, 'Qxe7', `Expected Capablanca to pick simplifying queen trade Qxe7, got ${capaPick.san}`);
  assert.notEqual(petroPick.san, 'Bxh7+', `Expected Petrosian to avoid risky Bxh7+`);
});

test('buildOpponentProfile extracts players and auto-generates punish puzzles from blunders', () => {
  const [g] = parseMultiPgn(`[Event "Club"]
[White "RivalPlayer"]
[Black "Hero"]
[Result "0-1"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Na5 6. Bb5+ c6 7. dxc6 bxc6 8. Be2 h6 9. Nf3 e4 0-1`);

  // Simulate analyzed blunder on White's ply 9 (5. exd5) so Black punishes on ply 10
  const ply9 = g.mainlineIds[9];
  const ply10 = g.mainlineIds[10];
  g.analyzed = true;
  g.nodes[ply9].cpLoss = 240;
  g.nodes[ply9].classification = 'blunder';
  g.nodes[ply9].bestMoveUci = 'd2d3';
  g.nodes[ply9].bestMoveSan = 'd3';
  g.nodes[ply10].bestMoveUci = 'c6a5';
  g.nodes[ply10].bestMoveSan = 'Na5';
  g.nodes[ply10].bestLineSan = ['Na5', 'Bb5+', 'c6'];

  const candidates = extractPlayerCandidates([g]);
  assert.equal(candidates.length, 2);
  const profile = buildOpponentProfile([g], { name: 'RivalPlayer' });
  assert.equal(profile.sourceGamesCount, 1);
  assert.equal(profile.puzzles.length, 1);
  assert.equal(profile.puzzles[0].kind, 'punish');
  assert.equal(profile.puzzles[0].bestMoveSan, 'Na5');
});

test('SM-2 SRS schedules intervals properly on pass and resets on lapse', () => {
  const t0 = 1_700_000_000_000;
  let card = createSrsCard({ id: 'c1', kind: 'opening', refId: 'op_italian::main', title: 'Italian', now: t0 });
  assert.equal(isCardDue(card, t0), true);

  card = reviewSrsCard(card, 4, t0); // rep 1 -> 1 day
  assert.equal(card.repetitions, 1);
  assert.equal(card.intervalDays, 1);
  assert.equal(isCardDue(card, t0 + 1000), false);

  card = reviewSrsCard(card, 4, t0 + 86_400_000); // rep 2 -> 6 days
  assert.equal(card.repetitions, 2);
  assert.equal(card.intervalDays, 6);

  card = reviewSrsCard(card, 1, t0 + 7 * 86_400_000); // lapse -> reset
  assert.equal(card.repetitions, 0);
  assert.equal(card.lapses, 1);
  assert.equal(card.intervalDays, 0.5);
});

test('Adaptive puzzle rating, Woodpecker cycles and PGN blunder extraction work cleanly', () => {
  const winUpd = updatePuzzleRating(1350, 140, 1500, true);
  assert.ok(winUpd.delta > 15 && winUpd.newRating > 1350);
  const lossUpd = updatePuzzleRating(1350, 140, 1200, false);
  assert.ok(lossUpd.delta < -15 && lossUpd.newRating < 1350);

  const mockPool = [
    { id: 'p1', fen: '', moves: ['e2e4'], hasSetupMove: false, rating: 1360, themes: ['fork'], source: 'lichess' },
    { id: 'p2', fen: '', moves: ['d2d4'], hasSetupMove: false, rating: 2050, themes: ['pin'], source: 'lichess' },
  ];
  const picked = pickAdaptivePuzzle(mockPool, { targetRating: 1350, solvedIds: new Set(), theme: 'all' });
  assert.equal(picked?.id, 'p1');

  let wp = createWoodpeckerSet({ name: 'Set 1', puzzleIds: ['p1', 'p2'], sourceKind: 'builtin', now: 1000 });
  wp = recordWoodpeckerAttempt(wp, true, 12, 13000);
  wp = recordWoodpeckerAttempt(wp, false, 18, 31000);
  assert.equal(wp.cycles[0].solvedCount, 1);
  assert.equal(wp.cycles[0].failedCount, 1);
  assert.equal(wp.cycles[0].durationSec, 30);
  assert.ok(wp.cycles[0].completedAt);

  wp = startNextWoodpeckerCycle(wp, 40000);
  assert.equal(wp.cycles.length, 2);
  assert.equal(wp.currentCycleIndex, 1);
  assert.equal(wp.currentPuzzleIndex, 0);

  const [g] = parseMultiPgn('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  g.analyzed = true;
  g.nodes[g.mainlineIds[3]].cpLoss = 260;
  g.nodes[g.mainlineIds[3]].bestMoveUci = 'f1c4';
  const blunders = extractBlunderPuzzlesFromGame(g);
  assert.equal(blunders.length, 1);
  assert.equal(blunders[0].moves[0], 'f1c4');
  assert.equal(blunders[0].hasSetupMove, false);
});

test('LLM coach builds strictly grounded prompts with FEN, Stockfish PV and Style DNA', async () => {
  const [g] = parseMultiPgn('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  const node = g.nodes[g.mainlineIds[5]]; // Bb5
  const posPrompt = buildGroundedPositionPrompt({
    game: g,
    node,
    liveLines: [{ multipv: 1, depth: 14, scoreCp: 35, pvUci: ['a7a6'], pvSan: ['a6', 'Ba4'] }],
    question: 'Какой план белых?',
  });
  assert.ok(posPrompt.system.includes('Stockfish'));
  assert.ok(posPrompt.user.includes(node.fen));
  assert.ok(posPrompt.user.includes('a6 Ba4'));
  assert.ok(posPrompt.user.includes('Какой план белых?'));

  const legends = JSON.parse(await fs.readFile(path.join(ROOT, 'public', 'data', 'legends.json'), 'utf8'));
  const tal = legends[0].profile;
  const scoutPrompt = buildGroundedScoutingPrompt(tal, 'Как сбить с толку?');
  assert.ok(scoutPrompt.user.includes(tal.name));
  assert.ok(scoutPrompt.user.includes(`Агрессия=${tal.styleDna.aggression}`));
  assert.ok(scoutPrompt.user.includes('Как сбить с толку?'));
});

test('computeUserSkillSummary computes bounded 0..100 skill radar from training telemetry', () => {
  const empty = computeUserSkillSummary({
    trainingProfile: {
      key: 'default',
      puzzleRating: 1350,
      puzzleRd: 140,
      solvedCount: 0,
      failedCount: 0,
      streak: 0,
      bestStreak: 0,
      solvedPuzzleIds: [],
      completedLessonIds: [],
      completedStudyIds: [],
      customPuzzles: [],
      customOpenings: [],
      updatedAt: 0,
    },
    srsCards: [],
    woodpeckerSets: [],
    games: [],
    opponents: [],
  });
  const active = computeUserSkillSummary({
    trainingProfile: {
      key: 'default',
      puzzleRating: 1750,
      puzzleRd: 80,
      solvedCount: 25,
      failedCount: 4,
      streak: 6,
      bestStreak: 9,
      solvedPuzzleIds: [],
      completedLessonIds: ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'],
      completedStudyIds: ['s1', 's2', 's3', 's4'],
      customPuzzles: [],
      customOpenings: [],
      updatedAt: 0,
    },
    srsCards: [
      { id: 'c1', kind: 'opening', refId: 'a', title: 'A', easeFactor: 2.5, intervalDays: 6, repetitions: 3, lapses: 0, nextReviewAt: 0 },
    ],
    woodpeckerSets: [],
    games: [],
    opponents: [],
  });
  assert.ok(active.overallScore > empty.overallScore);
  assert.ok(active.tactics > empty.tactics);
  assert.ok(active.theory > empty.theory);
  assert.ok(active.overallScore <= 100 && active.overallScore >= 0);
});

// ============================================================================
// Audit Regression Suite (v1.1.0)
// ============================================================================

test('splitMultiPgn handles BOM, CRLF, escaped quotes, braces in headers/comments, and header-only FEN games', () => {
  const raw =
    '\uFEFF[Event "Cup {Group A}"]\r\n' +
    '[White "Alpha \\"The King\\""]\r\n' +
    '[Black "Beta \\\\ Jr"]\r\n\r\n' +
    '1. e4 e5 { non-nesting { brace } ; { line comment brace\r\n' +
    '2. Nf3 Nc6 1-0\r\n\r\n' +
    '[Event "The \\"Immortal\\" Game"]\r\n' +
    '[White "Anderssen"]\r\n' +
    '[Black "Kieseritzky"]\r\n\r\n' +
    '1. e4 e5 2. f4 exf4 *\r\n\r\n' +
    '[SetUp "1"]\r\n' +
    '[FEN "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"]\r\n\r\n' +
    '[SetUp "1"]\r\n' +
    '[FEN "8/8/8/8/8/5k2/4P3/4K3 b - - 0 1"]\r\n';

  const chunks = splitMultiPgn(raw);
  assert.equal(chunks.length, 4, `Expected 4 games, got ${chunks.length}`);

  const games = parseMultiPgn(raw);
  assert.equal(games.length, 4);
  assert.equal(games[0].event, 'Cup {Group A}');
  assert.equal(games[0].white, 'Alpha "The King"');
  assert.equal(games[0].black, 'Beta \\ Jr');
  assert.equal(games[1].event, 'The "Immortal" Game');
  assert.equal(games[2].initialFen, '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');
  assert.equal(games[3].initialFen, '8/8/8/8/8/5k2/4P3/4K3 b - - 0 1');
});

test('exportGameToPgn round-trips multiple NAGs, [%csl] colors, braces in comments, escaped headers, and movetext Result', () => {
  const pgn = `[Event "Test \\"Quote\\" \\\\ Slash"]
[White "A"]
[Black "B"]
[Result "*"]

1. e4! $14 { [%csl Re5,Bd4,Yf3,Gg2] [%cal Re4d5,Be2e4] Note } e5 (1... c5 { Sicilian } 2. Nf3 (2. Nc3 Nc6) 2... d6) 2. Nf3! ? 1-0`;

  const [game] = parseMultiPgn(pgn);
  assert.ok(game);
  assert.equal(game.result, '1-0', 'Movetext result 1-0 should override wildcard header Result "*"');

  const e4 = game.nodes[game.mainlineIds[1]];
  assert.deepEqual(e4.nags, [1, 14]);
  assert.equal(e4.circles.length, 4);
  assert.equal(e4.circles[0].color, '#e55b5b'); // Red
  assert.equal(e4.circles[1].color, '#559df6'); // Blue
  assert.equal(e4.circles[2].color, '#dfa13e'); // Yellow
  assert.equal(e4.circles[3].color, '#36b984'); // Green

  // Inject braces into user note and multiple glyphs [1, 2] on Nf3
  e4.comment = 'Check {braces} safely';
  const nf3 = game.nodes[game.mainlineIds[3]];
  nf3.nags = [1, 2];

  const exported = exportGameToPgn(game);
  const [reparsed] = parseMultiPgn(exported);
  assert.ok(reparsed);
  assert.equal(reparsed.event, 'Test "Quote" \\ Slash');
  assert.equal(reparsed.mainlineIds.length, game.mainlineIds.length);

  const reE4 = reparsed.nodes[reparsed.mainlineIds[1]];
  assert.deepEqual(reE4.nags, [1, 14]);
  assert.deepEqual(
    reE4.circles.map((c) => c.color),
    ['#e55b5b', '#559df6', '#dfa13e', '#36b984']
  );
  assert.equal(reE4.comment, 'Check (braces) safely');

  const reNf3 = reparsed.nodes[reparsed.mainlineIds[3]];
  assert.equal(reNf3.san, 'Nf3');
  assert.deepEqual(reNf3.nags, [1, 2]);
});

test('parseMultiPgn resists deep paren DoS, rejects corrupt [FEN], supports 4-field FEN & e.p., and stops broken branches', () => {
  // 1. Deeply nested parens (20,000) must not overflow call stack or hang
  const deep = '1. e4 ' + '('.repeat(20000) + '1. d4' + ')'.repeat(20000) + ' 1... e5';
  const t0 = performance.now();
  const deepGames = parseMultiPgn(deep);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1000, `Deep paren parse took too long: ${elapsed}ms`);
  assert.equal(deepGames.length, 1);

  // 2. Corrupt [FEN] with [SetUp "1"] must be rejected cleanly (not faked as starting position)
  const badFen = '[SetUp "1"]\n[FEN "not-a-valid-fen"]\n\n*';
  assert.equal(parseMultiPgn(badFen).length, 0);

  // 3. 4-field EPD/FEN accepted
  const epd = '4k3/8/8/8/8/8/4P3/4K3 w - -';
  const [epdGame] = parseMultiPgn(epd);
  assert.ok(epdGame);
  assert.equal(epdGame.initialFen, '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1');

  // 4. Truncated/illegal SAN mid-branch halts only that branch (no wrong-turn splicing)
  const broken = '1. e4 e5 2. BADMOVE 3. Nf3 Nc6';
  const [brokenGame] = parseMultiPgn(broken);
  assert.ok(brokenGame);
  assert.equal(brokenGame.mainlineIds.length, 3); // root, e4, e5 — stops cleanly at BADMOVE

  // 5. En passant "e.p." annotation & 0-0+ castling
  const epGamePgn = '1. e4 c5 2. e5 d5 3. exd6 e.p. exd6 4. Nf3 Nf6 5. Be2 Be7 6. 0-0 0-0';
  const [epGame] = parseMultiPgn(epGamePgn);
  assert.ok(epGame);
  assert.equal(epGame.mainlineIds.length, 13);
  assert.equal(epGame.nodes[epGame.mainlineIds[5]].san, 'exd6');
  assert.equal(epGame.nodes[epGame.mainlineIds[11]].san, 'O-O');
});

test('boardAnalysis avoids Knight-vs-defended-Bishop false en-prise, ignores King attacking defended piece, detects en passant, and survives invalid FEN', () => {
  // White Bishop on c4 defended by pawn b3, attacked ONLY by Black Knight on a5 -> equal minor trade, NOT en-prise
  const fenMinor = '4k3/8/8/n7/2B5/1P6/8/4K3 w - - 0 1';
  const hangingMinor = findHangingPieces(fenMinor);
  assert.equal(hangingMinor.find((h) => h.square === 'c4'), undefined);

  // White pawn e5 defended by d4, attacked ONLY by Black King on d6 -> King cannot take defended pawn!
  const fenKingAttack = '8/8/3k4/4P3/3P4/8/8/4K3 w - - 0 1';
  assert.equal(findHangingPieces(fenKingAttack).find((h) => h.square === 'e5'), undefined);

  // En passant motif detection
  const beforeEp = '4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1';
  const afterEp = '4k3/8/3P4/8/8/8/8/4K3 b - - 0 1';
  const epMotifs = detectMoveMotifs(beforeEp, 'e5d6', afterEp);
  assert.ok(epMotifs.includes('Взятие на проходе'), `Expected en passant motif, got ${epMotifs}`);

  // Invalid FEN returns safe empty structures instead of throwing
  assert.deepEqual(findHangingPieces('invalid-fen'), []);
  assert.equal(computeMaterialBalance('invalid-fen').diff, 0);
  assert.deepEqual(detectMoveMotifs('bad', 'e2e4', 'bad'), []);
});

test('notation handles mate 0, NaN/Infinity, -0.0 normalization, and 0-0+ castling', () => {
  assert.equal(formatEval(undefined, 0), '#');
  assert.equal(formatEval(-3), '0.0'); // -0.0 normalized to 0.0
  assert.equal(formatEval(Number.NaN), '0.0');
  assert.equal(formatEval(Number.POSITIVE_INFINITY), '0.0');
  assert.equal(evalToWinPercent(Number.NaN), 50);
  assert.equal(formatSan('0-0+', 'ru', 'w'), 'O-O+');
  assert.equal(formatSan('0-0-0#', 'figurine', 'b'), 'O-O-O#');
});

test('parseInfoLine parses MultiPV, mate 0 / mate -1 perspective flips, and rejects bounds/info strings', () => {
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const blackTurnFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

  const wLine = parseInfoLine('info depth 14 multipv 2 score cp 45 pv e2e4 e7e5', 'w', startFen);
  assert.ok(wLine);
  assert.equal(wLine.multipv, 2);
  assert.equal(wLine.scoreCp, 45);
  assert.deepEqual(wLine.pvSan, ['e4', 'e5']);

  const bMateLoss = parseInfoLine('info depth 12 multipv 1 score mate -1 pv e7e5', 'b', blackTurnFen);
  assert.ok(bMateLoss);
  assert.equal(bMateLoss.scoreMate, 1, 'Black getting mated in 1 is +M1 for White');

  const wMate0 = parseInfoLine('info depth 0 score mate 0 pv e2e4', 'w', startFen);
  assert.equal(wMate0?.scoreMate, -1, 'White mated (mate 0) is -1 from White perspective');

  const bMate0 = parseInfoLine('info depth 0 score mate 0 pv e7e5', 'b', blackTurnFen);
  assert.equal(bMate0?.scoreMate, 1, 'Black mated (mate 0) is +1 from White perspective');

  // Bounds (including end-of-line) and info strings rejected
  assert.equal(parseInfoLine('info depth 10 score cp 50 upperbound pv e2e4', 'w', startFen), null);
  assert.equal(parseInfoLine('info depth 10 score cp 50 lowerbound', 'w', startFen), null);
  assert.equal(parseInfoLine('info string depth 10 score cp 50 pv e2e4', 'w', startFen), null);
});

test('StockfishClient prevents stale bestmove races on abort and auto-recovers after worker crash or timeout', async () => {
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const fenAfterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
  const fenAfterD4 = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';

  class MockWorker {
    msgListeners = new Set();
    errListeners = new Set();
    commands = [];
    terminated = false;
    constructor(onCommand) {
      this.onCommand = onCommand;
    }
    postMessage(cmd) {
      this.commands.push(cmd);
      this.onCommand(this, String(cmd));
    }
    addEventListener(type, fn) {
      if (type === 'message') this.msgListeners.add(fn);
      if (type === 'error') this.errListeners.add(fn);
    }
    removeEventListener(type, fn) {
      if (type === 'message') this.msgListeners.delete(fn);
      if (type === 'error') this.errListeners.delete(fn);
    }
    emit(data) {
      for (const fn of [...this.msgListeners]) fn({ data });
    }
    crash(message) {
      for (const fn of [...this.errListeners]) fn({ message });
    }
    terminate() {
      this.terminated = true;
    }
  }

  let workerCount = 0;
  const workers = [];
  const client = new StockfishClient({
    initTimeoutMs: 500,
    readyTimeoutMs: 300,
    searchTimeoutMs: 120,
    drainTimeoutMs: 250,
    workerFactory: () => {
      const idx = ++workerCount;
      let lastFen = '';
      const w = new MockWorker((self, cmd) => {
        if (cmd === 'uci') {
          queueMicrotask(() => self.emit('uciok'));
        } else if (cmd === 'isready') {
          queueMicrotask(() => self.emit('readyok'));
        } else if (cmd.startsWith('position fen ')) {
          lastFen = cmd.slice('position fen '.length);
        } else if (cmd.startsWith('go ')) {
          if (idx === 1 && lastFen === startFen) {
            // Worker 1 Job A: stays searching until stop arrives
            setTimeout(() => {
              if (!self.terminated) self.emit('info depth 4 multipv 1 score cp 20 pv e2e4');
            }, 5);
          } else if (idx === 1 && lastFen === fenAfterD4) {
            // Worker 1 Job B (immediately after aborted Job A): must receive d7d5, NOT stale e2e4!
            setTimeout(() => {
              if (!self.terminated) {
                self.emit('info depth 10 multipv 1 score cp -10 pv d7d5');
                self.emit('bestmove d7d5');
              }
            }, 15);
          } else if (idx === 1 && lastFen === fenAfterE4) {
            // Worker 1 Job C: crashes mid-search -> tests auto-recovery!
            setTimeout(() => self.crash('WASM OOM'), 10);
          } else if (idx === 2 && lastFen === fenAfterE4) {
            // Worker 2 hangs -> tests search timeout recovery!
          } else {
            // Worker 3 responds normally
            setTimeout(() => {
              if (!self.terminated) {
                self.emit('info depth 10 multipv 1 score cp -15 pv c7c5');
                self.emit('bestmove c7c5');
              }
            }, 10);
          }
        } else if (cmd === 'stop' && idx === 1 && lastFen === startFen) {
          // Emit delayed stale bestmove for aborted Job A after 20ms
          setTimeout(() => {
            if (!self.terminated) self.emit('bestmove e2e4');
          }, 20);
        }
      });
      workers.push(w);
      return w;
    },
  });

  // 1. Start Job A and abort mid-flight, then immediately start Job B on SAME worker -> must drain stale e2e4 and get d7d5!
  const acA = new AbortController();
  const jobA = client.analyzePosition(startFen, { depth: 10, multiPv: 1, signal: acA.signal });
  setTimeout(() => acA.abort(), 10);
  const resA = await jobA;
  assert.equal(resA.bestMoveUci, undefined);

  const resB = await client.analyzePosition(fenAfterD4, { depth: 10, multiPv: 1 });
  assert.equal(resB.bestMoveUci, 'd7d5', 'Job B must not be contaminated by aborted Job A stale bestmove');
  assert.equal(resB.lines[0].scoreCp, 10);

  // Pre-aborted signal returns immediately without touching active worker
  const preAborted = new AbortController();
  preAborted.abort();
  const skipped = await client.analyzePosition(fenAfterE4, { signal: preAborted.signal });
  assert.equal(skipped.lines.length, 0);

  // 2. Job C on Worker 1 triggers crash -> rejects cleanly and terminates Worker 1
  await assert.rejects(
    () => client.analyzePosition(fenAfterE4, { depth: 10, multiPv: 1 }),
    /Stockfish Worker error: WASM OOM/
  );
  assert.equal(workers[0].terminated, true);

  // 3. Next call spins up Worker 2 which hangs -> search timeout terminates Worker 2
  await assert.rejects(
    () => client.analyzePosition(fenAfterE4, { depth: 10, multiPv: 1 }),
    /Stockfish search timeout/
  );
  assert.equal(workers[1].terminated, true);

  // 4. Next call spins up Worker 3 and succeeds cleanly with White-normalized score (+15 cp for Black's -15 cp)
  const recovered = await client.analyzePosition(fenAfterE4, { depth: 10, multiPv: 1 });
  assert.equal(workerCount, 3);
  assert.equal(recovered.bestMoveUci, 'c7c5');
  assert.equal(recovered.lines[0].scoreCp, 15);

  // 5. Invalid FEN & checkmate handled without touching worker
  const invalidRes = await client.analyzePosition('bad-fen');
  assert.equal(invalidRes.lines.length, 0);
  const mateFen = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
  const mateRes = await client.analyzePosition(mateFen);
  assert.equal(mateRes.lines[0].scoreMate, -1);

  client.dispose();
});

test('styleProfiler, mimicryEngine and explainer handle empty/custom-FEN/checkmate/NaN edge cases', async () => {
  // matchPlayerName rejects single-char & "?" false positives while matching surnames
  assert.equal(matchPlayerName('A', 'Carlsen'), false);
  assert.equal(matchPlayerName('?', 'Carlsen'), false);
  assert.equal(matchPlayerName('Tal, Mikhail', 'Tal'), true);

  // 0 matched games + custom FEN game does not pollute opening book or produce NaN
  const customFenGame = createEmptyGame('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', 'Endgame');
  customFenGame.white = 'Tester';
  const withMove = addMoveToGame(customFenGame, customFenGame.rootId, 'e2', 'e4');
  assert.ok(withMove);

  const emptyProfile = buildOpponentProfile([], { name: 'Nobody' });
  assert.equal(emptyProfile.sourceGamesCount, 0);
  for (const val of Object.values(emptyProfile.styleDna)) {
    assert.ok(Number.isFinite(val) && val >= 0 && val <= 100);
  }

  const customProfile = buildOpponentProfile([withMove.game], { name: 'Tester' });
  assert.equal(Object.keys(customProfile.openingBookWhite).length, 0);

  // MimicryEngine: unsorted/illegal candidates & NaN eloOverride handled; checkmate throws clean error
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const pick = selectMimicryMoveFromCandidates(
    startFen,
    [
      { uci: 'e1e8', san: 'Ke8', scoreCp: 9999, pvSan: ['Ke8'] }, // illegal move filtered out
      { uci: 'a2a3', san: 'a3', scoreCp: -40, pvSan: ['a3'] },
      { uci: 'e2e4', san: 'e4', scoreCp: 35, pvSan: ['e4'] },
    ],
    emptyProfile,
    { deterministic: true, eloOverride: Number.NaN }
  );
  assert.equal(pick.uci, 'e2e4');

  const checkmateFen = 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
  assert.throws(
    () => selectMimicryMoveFromCandidates(checkmateFen, [], emptyProfile, { deterministic: true }),
    /нет легальных ходов/
  );

  // Explainer survives NaN scores & invalid FEN
  const exp = classifyAndExplainMove({
    node: { ...withMove.game.nodes[withMove.newNodeId], fenBefore: 'bad', fen: 'bad' },
    evalBeforeCp: Number.NaN,
    evalAfterCp: Number.POSITIVE_INFINITY,
  });
  assert.ok(Number.isFinite(exp.cpLoss) && Number.isFinite(exp.accuracy));
});

test('llmCoach uses x-goog-api-key header, redacts secrets, enforces timeout, validates URLs, and stays isolated from backups', async () => {
  assert.throws(() => validateOpenAiBaseUrl('javascript:alert(1)'));
  assert.throws(() => validateOpenAiBaseUrl('http://example.com/v1'));
  assert.equal(validateOpenAiBaseUrl('http://localhost:11434/v1'), 'http://localhost:11434/v1');
  assert.equal(validateOpenAiBaseUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');

  const origFetch = globalThis.fetch;
  const secretKey = 'AIzaSyTEST_SECRET_KEY_987654';
  try {
    // 1. Verify Gemini key goes in header, NEVER query string, and is redacted from errors
    let capturedUrl = '';
    let capturedHeaders = null;
    globalThis.fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = init?.headers;
      return new Response(`Bad key ${secretKey} rejected`, { status: 401 });
    };
    await assert.rejects(
      () =>
        askLlmCoach(
          { provider: 'gemini', apiKey: secretKey, model: 'gemini-2.5-flash' },
          { system: 's', user: 'u' }
        ),
      (err) => {
        assert.ok(!err.message.includes(secretKey), 'Secret leaked into error message!');
        assert.ok(err.message.includes('401'));
        return true;
      }
    );
    assert.ok(!capturedUrl.includes(secretKey), 'Secret must NOT appear in Gemini URL query!');
    assert.equal(capturedHeaders['x-goog-api-key'], secretKey);

    // 2. Verify request timeout aborts hanging fetch
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError'))
        );
      });
    await assert.rejects(
      () =>
        askLlmCoach(
          { provider: 'gemini', apiKey: secretKey, model: 'gemini-2.5-flash' },
          { system: 's', user: 'u' },
          undefined,
          40
        ),
      /Превышено время ожидания/
    );
  } finally {
    globalThis.fetch = origFetch;
  }

  // 3. Backup payload strictly excludes any BYOK key
  const backup = buildBackupPayload({
    prefs: DEFAULT_PREFERENCES,
    games: [],
    opponents: [],
    trainingProfile: DEFAULT_TRAINING_PROFILE,
    srsCards: [],
    woodpeckerSets: [],
  });
  const serialized = JSON.stringify(backup);
  assert.ok(!serialized.includes('apiKey') && !serialized.includes('cf-byok-llm-config'));
});

test('SRS and adaptive rating protect against NaN, Infinity, negatives, and boundary edge cases', () => {
  const corruptCard = {
    id: 'c_bad',
    kind: 'opening',
    refId: 'op::b1',
    title: 'Corrupt',
    easeFactor: Number.NaN,
    intervalDays: -99,
    repetitions: Number.POSITIVE_INFINITY,
    lapses: -3,
    nextReviewAt: Number.NaN,
  };
  assert.equal(isCardDue(corruptCard, 1_700_000_000_000), true);
  const fixed = reviewSrsCard(corruptCard, 4, 1_700_000_000_000);
  assert.ok(Number.isFinite(fixed.easeFactor) && fixed.easeFactor >= 1.3 && fixed.easeFactor <= 3.5);
  assert.ok(Number.isFinite(fixed.intervalDays) && fixed.intervalDays >= 1 && fixed.intervalDays <= 3650);
  assert.ok(Number.isFinite(fixed.nextReviewAt));
  assert.equal(formatIntervalRu(Number.NaN), 'Сейчас');

  // Extreme repetitive reviews remain capped <= 3650 days
  let capCard = createSrsCard({ id: 'cap', kind: 'opening', refId: 'r', title: 'T', now: 1000 });
  for (let i = 0; i < 40; i++) {
    capCard = reviewSrsCard(capCard, 5, 1000 + i * 86_400_000);
  }
  assert.ok(capCard.intervalDays <= 3650);

  // Rating NaN / negative / cap boundary safety
  const nanRating = updatePuzzleRating(Number.NaN, -50, Number.POSITIVE_INFINITY, true);
  assert.ok(Number.isFinite(nanRating.newRating) && Number.isFinite(nanRating.newRd));
  const atCapWin = updatePuzzleRating(2600, 100, 2600, true);
  assert.equal(atCapWin.newRating, 2600);
  assert.equal(atCapWin.delta, 0);

  // Single matching puzzle with excludeId falls back rather than blanking board
  const singlePool = [
    { id: 'only1', fen: '', moves: ['e2e4'], hasSetupMove: false, rating: 1400, themes: ['smotheredMate'], source: 'lichess' },
  ];
  const fallbackPick = pickAdaptivePuzzle(singlePool, {
    targetRating: Number.NaN,
    solvedIds: new Set(['only1']),
    theme: 'smotheredMate',
    excludeId: 'only1',
  });
  assert.equal(fallbackPick?.id, 'only1');
});

test('Woodpecker, blunderConverter and skillRadar handle duplicates, completed cycles, illegal moves and NaN', () => {
  // Woodpecker deduplication, completed-cycle lock, NaN elapsedSec, and sanitization
  let wp = createWoodpeckerSet({
    name: 'Dupes',
    puzzleIds: ['p1', 'p1', '', 'p2', 'p2'],
    sourceKind: 'builtin',
    now: 1000,
  });
  assert.deepEqual(wp.puzzleIds, ['p1', 'p2']);
  wp = recordWoodpeckerAttempt(wp, true, Number.NaN, 2000);
  wp = recordWoodpeckerAttempt(wp, false, Number.POSITIVE_INFINITY, 3000);
  // Extra call after cycle completion must be ignored (no >100% overflow)
  const afterExtra = recordWoodpeckerAttempt(wp, true, 10, 4000);
  assert.equal(afterExtra.cycles[0].solvedCount, 1);
  assert.equal(afterExtra.cycles[0].failedCount, 1);
  assert.equal(afterExtra.cycles[0].durationSec, 2);
  assert.equal(formatDurationRu(Number.NaN), '0 с');

  const sanitizedWp = sanitizeWoodpeckerSet(
    { ...wp, currentCycleIndex: 99, currentPuzzleIndex: 99 },
    new Set(['p2'])
  );
  assert.deepEqual(sanitizedWp.puzzleIds, ['p2']);
  assert.equal(sanitizedWp.currentCycleIndex, 0);
  assert.equal(sanitizedWp.currentPuzzleIndex, 1);

  // blunderConverter rejects illegal bestMoveUci, same-as-played move, and invalid fenBefore
  const [g] = parseMultiPgn('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6');
  g.analyzed = true;
  g.nodes[g.mainlineIds[1]].cpLoss = 300;
  g.nodes[g.mainlineIds[1]].bestMoveUci = 'e2e4'; // identical to played move -> skip
  g.nodes[g.mainlineIds[2]].cpLoss = 300;
  g.nodes[g.mainlineIds[2]].bestMoveUci = 'a1h8'; // illegal in fenBefore -> skip
  g.nodes[g.mainlineIds[3]].cpLoss = 250;
  g.nodes[g.mainlineIds[3]].bestMoveUci = 'f1c4'; // valid legal move -> keep
  const extracted = extractBlunderPuzzlesFromGame(g);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].moves[0], 'f1c4');

  // skillRadar survives NaN telemetry
  const radar = computeUserSkillSummary({
    trainingProfile: {
      ...DEFAULT_TRAINING_PROFILE,
      puzzleRating: Number.NaN,
      solvedCount: Number.NaN,
    },
    srsCards: [],
    woodpeckerSets: [],
    games: [],
    opponents: [],
  });
  assert.ok(Number.isFinite(radar.overallScore) && radar.overallScore >= 8 && radar.overallScore <= 100);
});

test('validateBackupSnapshot validates structure, strips prototype/BYOK keys, and skips corrupt items safely', () => {
  assert.throws(() => validateBackupSnapshot(null), /JSON-объект/);
  assert.throws(() => validateBackupSnapshot({ games: 'bad' }), /отсутствует список партий/);
  assert.throws(() => validateBackupSnapshot({ games: [{ broken: true }] }), /повреждены/);

  const validGame = createEmptyGame();
  const payload = JSON.parse(
    JSON.stringify({
      version: 3,
      llmConfig: { apiKey: 'should-be-ignored' },
      prefs: { theme: 'invalid-theme', targetElo: 99999, engineDepth: -5, overlays: { soundEnabled: false } },
      games: [validGame, validGame, { id: 'corrupt', nodes: null }],
      opponents: [{ id: 'bad_opp', name: 'Half', styleDna: { aggression: 'NaN' } }],
      srsCards: [
        { id: 's1', kind: 'opening', refId: 'op::b', easeFactor: 999, intervalDays: -4, repetitions: 2, lapses: 0, nextReviewAt: 1000 },
        { id: '', kind: 'opening', refId: 'bad' },
      ],
      woodpeckerSets: [{ id: 'w1', name: 'S', puzzleIds: ['p1', 'p1'], cycles: [] }],
    })
  );

  const validated = validateBackupSnapshot(payload);
  assert.equal(validated.games.length, 1);
  assert.equal(validated.prefs?.theme, 'dark');
  assert.equal(validated.prefs?.targetElo, 2600);
  assert.equal(validated.prefs?.engineDepth, 6);
  assert.equal(validated.prefs?.overlays.soundEnabled, false);
  assert.equal(validated.opponents?.length, 0);
  assert.equal(validated.srsCards?.length, 1);
  assert.equal(validated.srsCards?.[0].easeFactor, 3.5);
  assert.equal(validated.woodpeckerSets?.length, 1);
  assert.deepEqual(validated.woodpeckerSets?.[0].puzzleIds, ['p1']);
  assert.equal(validated.skippedCount, 4);
  assert.equal('llmConfig' in validated, false);
});

test('importExternalGames enforces username validation, AbortSignal, timeout, and Chess.com 429 & URL filtering', async () => {
  await assert.rejects(
    () => importExternalGames({ platform: 'lichess', username: 'bad user!@#' }),
    /латинские буквы/
  );

  const origFetch = globalThis.fetch;
  try {
    // 1. Chess.com: ignores untrusted archive URLs, stops cleanly on 429 returning already fetched games
    let calls = 0;
    globalThis.fetch = async (url) => {
      calls++;
      const s = String(url);
      if (s.endsWith('/games/archives')) {
        return new Response(
          JSON.stringify({
            archives: [
              'https://evil.example.com/steal',
              'https://api.chess.com/pub/player/hikaru/games/2026/11',
              'https://api.chess.com/pub/player/hikaru/games/2026/12',
            ],
          }),
          { status: 200 }
        );
      }
      if (s.endsWith('/2026/12')) {
        return new Response(
          JSON.stringify({
            games: [{ rules: 'chess', time_class: 'blitz', pgn: '[White "Hikaru"]\n[Black "Opp"]\n\n1. e4 e5 1-0' }],
          }),
          { status: 200 }
        );
      }
      return new Response('Too Many Requests', { status: 429 });
    };

    const games = await importExternalGames({
      platform: 'chesscom',
      username: 'Hikaru',
      maxGames: 5,
      perfType: 'blitz',
    });
    assert.equal(games.length, 1);
    assert.equal(calls, 3); // archives + 2026/12 + 2026/11 (429 stops loop; evil URL filtered)

    // 2. Timeout aborts hanging Lichess request
    globalThis.fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError'))
        );
      });
    await assert.rejects(
      () => importExternalGames({ platform: 'lichess', username: 'DrNykterstein', timeoutMs: 40 }),
      /Превышено время ожидания/
    );
  } finally {
    globalThis.fetch = origFetch;
    clearExternalImportCache();
  }
});

test('public/sw.js cache version stays synced with APP_CACHE_NAME and enforces safe offline caching rules', async () => {
  const swText = await fs.readFile(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.ok(
    swText.includes(`const CACHE_NAME = '${APP_CACHE_NAME}';`),
    `public/sw.js CACHE_NAME must match APP_CACHE_NAME (${APP_CACHE_NAME})`
  );
  assert.ok(swText.includes("req.method !== 'GET'"));
  assert.ok(swText.includes('url.origin !== self.location.origin'));
  assert.ok(swText.includes("res.status === 200 && res.type === 'basic'"));
  assert.ok(swText.includes('caches.delete'));
  assert.ok(swText.includes('status: 503'));
  assert.ok(swText.includes("req.mode === 'navigate'"));
});

test('StockfishClient survives 10x concurrent burst aborts and recovers from init() failure without poisoning readyPromise', async () => {
  const fens = [
    ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'e2e4'],
    ['rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 'c7c5'],
    ['rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1', 'd7d5'],
  ];
  const moveByFen = new Map(fens);

  let spawns = 0;
  const client = new StockfishClient({
    initTimeoutMs: 200,
    readyTimeoutMs: 200,
    searchTimeoutMs: 400,
    drainTimeoutMs: 200,
    workerFactory: () => {
      const id = ++spawns;
      const msg = new Set();
      const err = new Set();
      let curFen = fens[0][0];
      let searching = false;
      let timer = null;
      const emit = (d) => {
        for (const fn of [...msg]) fn({ data: d });
      };
      return {
        postMessage(cmd) {
          const s = String(cmd);
          if (s === 'uci') {
            if (id === 1) {
              // First worker fails during init!
              queueMicrotask(() => {
                for (const fn of [...err]) fn({ message: 'init boom' });
              });
            } else {
              queueMicrotask(() => emit('uciok'));
            }
          } else if (s === 'isready') {
            queueMicrotask(() => emit('readyok'));
          } else if (s.startsWith('position fen ')) {
            curFen = s.slice('position fen '.length);
          } else if (s.startsWith('go ')) {
            searching = true;
            const bm = moveByFen.get(curFen) ?? 'e2e4';
            timer = setTimeout(() => {
              searching = false;
              emit(`info depth 8 multipv 1 score cp 20 pv ${bm}`);
              emit(`bestmove ${bm}`);
            }, 8);
          } else if (s === 'stop' && searching) {
            clearTimeout(timer);
            searching = false;
            const bm = moveByFen.get(curFen) ?? 'e2e4';
            setTimeout(() => emit(`bestmove ${bm}`), 3);
          }
        },
        addEventListener(type, fn) {
          if (type === 'message') msg.add(fn);
          if (type === 'error') err.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'message') msg.delete(fn);
          if (type === 'error') err.delete(fn);
        },
        terminate() {
          clearTimeout(timer);
        },
      };
    },
  });

  // Worker 1 fails during init -> rejects cleanly without poisoning readyPromise
  await assert.rejects(() => client.init(), /init boom/);

  // 10 consecutive randomized abort/overlap bursts must all resolve accurately on Worker 2
  for (let round = 0; round < 10; round++) {
    const [fenA] = fens[round % fens.length];
    const [fenB, expectedB] = fens[(round + 1) % fens.length];
    const ac = new AbortController();
    const pA = client.analyzePosition(fenA, { depth: 8, multiPv: 1, movetime: 50, signal: ac.signal });
    setTimeout(() => ac.abort(), 2);
    const pB = client.analyzePosition(fenB, { depth: 8, multiPv: 1, movetime: 50 });
    const [, resB] = await Promise.all([pA, pB]);
    assert.equal(resB.bestMoveUci, expectedB, `Round ${round} mismatch: got ${resB.bestMoveUci}`);
  }
  assert.equal(spawns, 2);
  client.dispose();
});

test('validateBackupSnapshot rejects cyclic GameRecord trees, malformed MoveNodes, incomplete OpponentProfiles, and broken customPuzzles/customOpenings', async () => {
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const validGame = createEmptyGame();

  // 1a. Self-loop cyclic GameRecord (n0.children = ['n0'])
  const selfCycleGame = structuredClone(validGame);
  selfCycleGame.id = 'g_self_cycle';
  selfCycleGame.nodes.n0.children = ['n0'];

  // 1b. Two-node cycle (n0 -> n1 -> n0)
  const [twoNodeGame] = parseMultiPgn('1. e4');
  twoNodeGame.id = 'g_two_cycle';
  const n1Id = twoNodeGame.mainlineIds[1];
  twoNodeGame.nodes[n1Id].children = ['n0'];

  // 1c. MoveNode missing required arrays (children/arrows/circles/nags)
  const missingArraysGame = structuredClone(validGame);
  missingArraysGame.id = 'g_missing_arrays';
  delete missingArraysGame.nodes.n0.arrows;
  delete missingArraysGame.nodes.n0.circles;
  delete missingArraysGame.nodes.n0.nags;

  // 1d. OpponentProfile with phaseStats: { hasEngineData: true } missing opening/middlegame/endgame
  const legends = JSON.parse(await fs.readFile(path.join(ROOT, 'public', 'data', 'legends.json'), 'utf8'));
  const validLegend = legends[0].profile;
  const brokenOpp = structuredClone(validLegend);
  brokenOpp.id = 'opp_broken_phase';
  brokenOpp.phaseStats = { hasEngineData: true };

  // 1e. TrainingProfile with customPuzzle missing themes[] and valid customPuzzle + broken customOpening
  const snapshot = validateBackupSnapshot({
    version: 3,
    games: [validGame, selfCycleGame, twoNodeGame, missingArraysGame],
    opponents: [validLegend, brokenOpp],
    trainingProfile: {
      ...DEFAULT_TRAINING_PROFILE,
      customPuzzles: [
        { id: 'bad_no_themes', fen: startFen, moves: ['e2e4'], rating: 1400 },
        { id: 'bad_fen', fen: 'not-a-fen', moves: ['e2e4'], themes: ['fork'], rating: 1400 },
        {
          id: 'good_puz',
          fen: startFen,
          moves: ['e2e4'],
          hasSetupMove: false,
          rating: 1450,
          themes: ['fork'],
          source: 'pgn_blunder',
        },
      ],
      customOpenings: [
        { id: 'bad_op', name: 'Bad', side: 'invalid', branches: [{ id: 'b1', name: 'B1', movesSan: ['e4'], movesUci: ['e2e4'], fenEnd: startFen, plan: '' }] },
        {
          id: 'good_op',
          ecoCode: 'C50',
          name: 'Italian',
          side: 'w',
          level: 'base',
          summary: 'S',
          keyPlans: ['Center'],
          branches: [
            {
              id: 'b1',
              name: 'Main',
              movesSan: ['e4', 'e5'],
              movesUci: ['e2e4', 'e7e5'],
              fenEnd: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
              plan: 'Develop',
            },
          ],
          isCustom: true,
        },
      ],
    },
  });

  assert.equal(snapshot.games.length, 1);
  assert.equal(snapshot.games[0].id, validGame.id);
  assert.equal(snapshot.opponents?.length, 1);
  assert.equal(snapshot.opponents?.[0].id, validLegend.id);
  assert.equal(snapshot.trainingProfile?.customPuzzles.length, 1);
  assert.equal(snapshot.trainingProfile?.customPuzzles[0].id, 'good_puz');
  assert.equal(snapshot.trainingProfile?.customOpenings.length, 1);
  assert.equal(snapshot.trainingProfile?.customOpenings[0].id, 'good_op');
  assert.equal(snapshot.skippedCount, 7); // 3 bad games + 1 bad opp + 2 bad puzzles + 1 bad opening

  // Verify downstream consumers succeed cleanly on validated payload
  assert.doesNotThrow(() => exportGameToPgn(snapshot.games[0]));
  const pickedPuz = pickAdaptivePuzzle(snapshot.trainingProfile.customPuzzles, {
    targetRating: 1450,
    solvedIds: new Set(),
    theme: 'fork',
  });
  assert.equal(pickedPuz?.id, 'good_puz');
  const mimicPick = selectMimicryMoveFromCandidates(
    startFen,
    [{ uci: 'e2e4', san: 'e4', scoreCp: 30, pvSan: ['e4'] }],
    snapshot.opponents[0],
    { deterministic: true }
  );
  assert.ok(mimicPick.uci.length >= 4);

  // Also verify ALL 6 real legend profiles pass deep validation
  const allLegendsSnapshot = validateBackupSnapshot({
    version: 3,
    games: [validGame],
    opponents: legends.map((l) => l.profile),
  });
  assert.equal(allLegendsSnapshot.opponents?.length, 6);
  assert.equal(allLegendsSnapshot.skippedCount, 0);
});

test('StockfishClient dispose() during slow init() cancels orphaned timer and does not kill replacement Worker 2', async () => {
  const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const workers = [];
  let spawns = 0;

  const client = new StockfishClient({
    initTimeoutMs: 45,
    readyTimeoutMs: 200,
    searchTimeoutMs: 400,
    drainTimeoutMs: 200,
    workerFactory: () => {
      const id = ++spawns;
      const msg = new Set();
      const err = new Set();
      const w = {
        terminated: false,
        postMessage(cmd) {
          const s = String(cmd);
          if (id === 1) {
            // Worker 1 hangs silently during init()
            return;
          }
          if (s === 'uci') {
            queueMicrotask(() => {
              for (const fn of [...msg]) fn({ data: 'uciok' });
            });
          } else if (s === 'isready') {
            queueMicrotask(() => {
              for (const fn of [...msg]) fn({ data: 'readyok' });
            });
          } else if (s.startsWith('go ')) {
            // Takes 95ms (> initTimeoutMs of 45ms) so any orphaned Worker 1 timer would fire mid-search!
            setTimeout(() => {
              if (w.terminated) return;
              for (const fn of [...msg]) fn({ data: 'info depth 8 multipv 1 score cp 25 pv e2e4' });
              for (const fn of [...msg]) fn({ data: 'bestmove e2e4' });
            }, 95);
          }
        },
        addEventListener(type, fn) {
          if (type === 'message') msg.add(fn);
          if (type === 'error') err.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'message') msg.delete(fn);
          if (type === 'error') err.delete(fn);
        },
        terminate() {
          w.terminated = true;
        },
      };
      workers.push(w);
      return w;
    },
  });

  // Start slow Worker 1 init, then dispose before initTimeoutMs fires
  const init1 = client.init();
  await new Promise((r) => setTimeout(r, 10));
  client.dispose();
  await assert.rejects(() => init1, /Stockfish client disposed/);
  assert.equal(workers[0].terminated, true);

  // Start healthy Worker 2 whose search runs past Worker 1's old 45ms timer window
  const res = await client.analyzePosition(startFen, { depth: 8, multiPv: 1 });
  assert.equal(workers.length, 2);
  assert.equal(workers[1].terminated, false, 'Orphaned Worker 1 timer must NEVER terminate Worker 2');
  assert.equal(res.bestMoveUci, 'e2e4');
  client.dispose();
});

test('importExternalGames enforces timeout and external AbortSignal during response body read (text & json)', async () => {
  const origFetch = globalThis.fetch;
  try {
    // 1. Timeout during Lichess res.text() body read must abort internal signal and throw timeout error
    let internalSignalAbortedOnTimeout = false;
    let bodyCanceledOnTimeout = false;
    globalThis.fetch = async (_url, init) => ({
      ok: true,
      status: 200,
      body: {
        cancel: async () => {
          bodyCanceledOnTimeout = true;
        },
      },
      text: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            internalSignalAbortedOnTimeout = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    });

    await assert.rejects(
      () => importExternalGames({ platform: 'lichess', username: 'DrNykterstein', timeoutMs: 40 }),
      /Превышено время ожидания/
    );
    assert.equal(internalSignalAbortedOnTimeout, true);
    assert.equal(bodyCanceledOnTimeout, true);

    // 2. External AbortSignal during Lichess res.text() body read must abort internal signal and throw AbortError
    let internalSignalAbortedOnCancel = false;
    globalThis.fetch = async (_url, init) => ({
      ok: true,
      status: 200,
      text: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            internalSignalAbortedOnCancel = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    });
    const ac1 = new AbortController();
    setTimeout(() => ac1.abort(), 20);
    await assert.rejects(
      () =>
        importExternalGames({
          platform: 'lichess',
          username: 'DrNykterstein',
          signal: ac1.signal,
          timeoutMs: 5000,
        }),
      (err) => err?.name === 'AbortError'
    );
    assert.equal(internalSignalAbortedOnCancel, true);

    // 3. External AbortSignal during Chess.com res.json() body read must propagate AbortError (NOT swallowed as null)
    globalThis.fetch = async (_url, init) => ({
      ok: true,
      status: 200,
      json: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    });
    const ac2 = new AbortController();
    setTimeout(() => ac2.abort(), 20);
    await assert.rejects(
      () =>
        importExternalGames({
          platform: 'chesscom',
          username: 'Hikaru',
          signal: ac2.signal,
          timeoutMs: 5000,
        }),
      (err) => err?.name === 'AbortError'
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('PWA offline precache manifest pipeline and RouteErrorBoundary are wired cleanly', async () => {
  const swText = await fs.readFile(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  const viteText = await fs.readFile(path.join(ROOT, 'vite.config.ts'), 'utf8');
  const appText = await fs.readFile(path.join(ROOT, 'src', 'App.tsx'), 'utf8');
  const settingsText = await fs.readFile(path.join(ROOT, 'src', 'pages', 'SettingsPage.tsx'), 'utf8');

  assert.ok(swText.includes('precache-manifest.json'), 'sw.js must precache manifest chunks');
  assert.ok(viteText.includes('precache-manifest.json'), 'vite.config.ts must emit precache-manifest.json');
  assert.ok(settingsText.includes('precache-manifest.json'), 'SettingsPage warm-up must cache lazy route chunks');
  assert.ok(appText.includes('RouteErrorBoundary'), 'App.tsx must wrap lazy routes in RouteErrorBoundary');
});

test('normalizeExternalUsername and content-based game deduplication prevent duplicate Chess.com / Lichess syncs', () => {
  assert.equal(normalizeExternalUsername('https://www.chess.com/member/Hikaru', 'chesscom'), 'Hikaru');
  assert.equal(normalizeExternalUsername('chess.com/players/MagnusCarlsen?tab=games', 'chesscom'), 'MagnusCarlsen');
  assert.equal(normalizeExternalUsername('https://lichess.org/@/DrNykterstein/all', 'lichess'), 'DrNykterstein');
  assert.equal(normalizeExternalUsername('  @GothamChess  ', 'chesscom'), 'GothamChess');

  const pgn1 = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.12.20"]
[White "Hikaru"]
[Black "OpponentA"]
[Result "1-0"]
[Link "https://www.chess.com/game/live/123456789"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0`;

  const pgn2 = `[Event "Live Chess"]
[Site "Chess.com"]
[Date "2026.12.21"]
[White "OpponentB"]
[Black "Hikaru"]
[Result "0-1"]
[Link "https://www.chess.com/game/live/987654321"]

1. d4 Nf6 2. c4 g6 3. Nc3 Bg7 0-1`;

  const [existingAnalyzed] = parseMultiPgn(pgn1, 'chesscom');
  existingAnalyzed.analyzed = true;
  existingAnalyzed.whiteAccuracy = 94;

  // Fresh re-download assigns new random IDs for the same game URL + 1 brand new game
  const reDownloaded = parseMultiPgn(`${pgn1}\n\n${pgn2}`, 'chesscom');
  assert.notEqual(reDownloaded[0].id, existingAnalyzed.id);
  assert.equal(getGameDedupeKey(reDownloaded[0]), getGameDedupeKey(existingAnalyzed));

  const { merged, added } = mergeGamesWithoutDuplicates([existingAnalyzed], reDownloaded);
  assert.equal(added.length, 1, 'only the genuinely new game should be added');
  assert.equal(merged.length, 2, 'merged library must contain 2 unique games');
  const keptOld = merged.find((g) => g.id === existingAnalyzed.id);
  assert.equal(keptOld?.analyzed, true, 'existing analyzed game metadata must be preserved');
});

test('OpponentProfile externalSource binding persists through buildOpponentProfile and backup validation', () => {
  const [g] = parseMultiPgn(`[Event "Live Chess"]
[White "Hikaru"]
[Black "Opponent"]
[WhiteElo "2900"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 1-0`, 'chesscom');

  const profile = buildOpponentProfile([g], {
    name: 'Hikaru',
    playerMatchName: 'Hikaru',
    externalSource: {
      platform: 'chesscom',
      username: 'Hikaru',
      perfType: 'blitz,rapid,classical',
      maxGames: 40,
      lastSyncedAt: 1700000000000,
    },
  });

  assert.equal(profile.externalSource?.platform, 'chesscom');
  assert.equal(profile.externalSource?.username, 'Hikaru');

  const validSnap = validateBackupSnapshot({
    version: 3,
    games: [g],
    opponents: [profile],
  });
  assert.equal(validSnap.opponents?.[0]?.externalSource?.platform, 'chesscom');
  assert.equal(validSnap.opponents?.[0]?.externalSource?.username, 'Hikaru');
  assert.equal(validSnap.opponents?.[0]?.externalSource?.maxGames, 40);

  // Invalid externalSource username should be safely stripped without crashing the profile
  const badBindingProfile = structuredClone(profile);
  badBindingProfile.externalSource = {
    platform: 'chesscom',
    username: '../evil?hack=1',
    perfType: 'all',
    maxGames: 40,
    lastSyncedAt: Date.now(),
  };
  const sanitizedSnap = validateBackupSnapshot({
    version: 3,
    games: [g],
    opponents: [badBindingProfile],
  });
  assert.equal(sanitizedSnap.opponents?.length, 1);
  assert.equal(sanitizedSnap.opponents?.[0]?.externalSource, undefined);
});

test('styleProfiler slices topOpenings strictly to ECO ply and never leaks post-ECO blunders (C44 Nxe4 regression)', async () => {
  const raw = await fs.readFile(path.join(ROOT, 'public', 'data', 'eco.json'), 'utf8');
  setEcoDictionaryForTests(JSON.parse(raw));

  // Reproduces exact real-world AkiraAwesome C44 case: opponent blundered 4... Nxe4??
  const [g1] = parseMultiPgn(`[Event "Live Chess"]
[White "AkiraAwesome"]
[Black "Blunderer"]
[Result "1-0"]

1. e4 e5 2. g3 Nc6 3. Nf3 Nf6 4. d3 Nxe4 5. dxe4 1-0`);

  const [g2] = parseMultiPgn(`[Event "Live Chess"]
[White "AkiraAwesome"]
[Black "SolidPlayer"]
[Result "0-1"]

1. e4 e5 2. g3 Nc6 3. Nf3 Bc5 4. Bg2 d6 5. O-O Nf6 0-1`);

  const profile = buildOpponentProfile([g1, g2], { name: 'AkiraAwesome' });
  const c44 = profile.topOpeningsWhite.find((o) => o.ecoCode === 'C44');
  assert.ok(c44, 'Expected C44 line in topOpeningsWhite');
  assert.deepEqual(
    c44.movesSan,
    ['e4', 'e5', 'g3', 'Nc6', 'Nf3'],
    `Expected clean 5-ply C44 ECO prefix without 4... Nxe4 blunder, got ${c44.movesSan.join(' ')}`
  );
  assert.equal(c44.movesUci.includes('f6e4'), false);
});

test('antiOpening trims legacy blunder lines, ranks SF-sound deviations over book, and rejects 4... Nxe4??', async () => {
  const raw = await fs.readFile(path.join(ROOT, 'public', 'data', 'eco.json'), 'utf8');
  setEcoDictionaryForTests(JSON.parse(raw));

  const [g1] = parseMultiPgn(`[Event "Live"]
[White "AkiraAwesome"]
[Black "Opp1"]
[Result "1-0"]

1. e4 e5 2. g3 Nc6 3. Nf3 Nf6 4. d3 Nxe4 5. dxe4 1-0`);

  const [g2] = parseMultiPgn(`[Event "Live"]
[White "AkiraAwesome"]
[Black "Opp2"]
[Result "0-1"]

1. e4 e5 2. g3 Nc6 3. Nf3 Nf6 4. d3 Bc5 5. Bg2 d6 0-1`);

  const [g3] = parseMultiPgn(`[Event "Live"]
[White "AkiraAwesome"]
[Black "Opp3"]
[Result "1-0"]

1. e4 e5 2. g3 Nc6 3. Nf3 Nf6 4. d3 Be7 5. Bg2 O-O 1-0`);

  const profile = buildOpponentProfile([g1, g2, g3], { name: 'AkiraAwesome' });

  // 1. Legacy cached IndexedDB line containing post-ECO blunder 4... Nxe4 is cleanly trimmed to ECO ply 5
  const legacyLine = {
    ...profile.topOpeningsWhite[0],
    movesSan: ['e4', 'e5', 'g3', 'Nc6', 'Nf3', 'Nf6', 'd3', 'Nxe4'],
    movesUci: ['e2e4', 'e7e5', 'g2g3', 'b8c6', 'g1f3', 'g8f6', 'd2d3', 'f6e4'],
  };
  const trimmed = trimOpeningLineToEco(legacyLine);
  assert.equal(trimmed.trimmed, true);
  assert.deepEqual(trimmed.movesSan, ['e4', 'e5', 'g3', 'Nc6', 'Nf3']);

  // Position after 1. e4 e5 2. g3 Nc6 3. Nf3 Nf6 4. d3 (Black to move)
  const fenBefore4Black = g1.nodes[g1.mainlineIds[7]].fen;
  const fenAfterBlunder = g1.nodes[g1.mainlineIds[8]].fen; // after 4... Nxe4??
  const fenAfterBc5 = g2.nodes[g2.mainlineIds[8]].fen; // after 4... Bc5 (AkiraAwesome 0% winrate!)
  const fenAfterBe7 = g3.nodes[g3.mainlineIds[8]].fen; // after 4... Be7 (AkiraAwesome 100% winrate!)
  const [gD5] = parseMultiPgn('1. e4 e5 2. g3 Nc6 3. Nf3 Nf6 4. d3 d5');
  const fenAfterD5 = gD5.nodes[gD5.mainlineIds[8]].fen; // out of AkiraAwesome's book!

  // Mock Stockfish MultiPV lines (White perspective: negative = better for Black)
  const sfLines = [
    { multipv: 1, depth: 12, scoreCp: -15, pvUci: ['d7d5', 'e4d5'], pvSan: ['d5', 'exd5'] },
    { multipv: 2, depth: 12, scoreCp: -10, pvUci: ['f8c5', 'f1g2'], pvSan: ['Bc5', 'Bg2'] },
    { multipv: 3, depth: 12, scoreCp: 5, pvUci: ['f8e7', 'f1g2'], pvSan: ['Be7', 'Bg2'] },
    { multipv: 4, depth: 12, scoreCp: 380, pvUci: ['f6e4', 'd3e4'], pvSan: ['Nxe4', 'dxe4'] },
  ];

  const ranked = rankAntiOpeningCandidates({
    fen: fenBefore4Black,
    userColor: 'b',
    profile,
    engineLines: sfLines,
  });

  // 4... Bc5 (sound + 0% opponent winrate) and 4... d5 (sound + out of book) must rank above 4... Be7 (100% opp winrate) and 4... Nxe4?? (blunder)
  assert.equal(ranked[0].san, 'Bc5', `Expected weak-branch sound move Bc5 first, got ${ranked[0].san}`);
  assert.equal(ranked[0].bookStatus, 'weak_branch');
  assert.equal(ranked[1].san, 'd5', `Expected out-of-book sound move d5 second, got ${ranked[1].san}`);
  assert.equal(ranked[1].bookStatus, 'out_of_book');
  const blunderCand = ranked.find((c) => c.san === 'Nxe4');
  assert.equal(blunderCand?.isSound, false);
  assert.equal(ranked[ranked.length - 1].san, 'Nxe4');

  // Evaluating 4... Nxe4?? must REJECT as blunder with refutation dxe4
  const blunderVerdict = evaluateUserAntiMove({
    fenBefore: fenBefore4Black,
    fenAfter: fenAfterBlunder,
    moveUci: 'f6e4',
    userColor: 'b',
    profile,
    precomputedLines: sfLines.slice(0, 3), // simulate Nxe4 not in top-3 -> uses afterMoveEval
    afterMoveEval: { multipv: 1, depth: 10, scoreCp: 380, pvUci: ['d3e4'], pvSan: ['dxe4'] },
  });
  assert.equal(blunderVerdict.accepted, false);
  assert.equal(blunderVerdict.severity, 'blunder');
  assert.equal(blunderVerdict.refutationSan, 'dxe4');
  assert.ok(blunderVerdict.cpLoss >= 350);

  // Evaluating 4... d5 must ACCEPT as anti_hit (out_of_book)
  const d5Verdict = evaluateUserAntiMove({
    fenBefore: fenBefore4Black,
    fenAfter: fenAfterD5,
    moveUci: 'd7d5',
    userColor: 'b',
    profile,
    precomputedLines: sfLines,
  });
  assert.equal(d5Verdict.accepted, true);
  assert.equal(d5Verdict.severity, 'anti_hit');
  assert.equal(d5Verdict.bookStatus, 'out_of_book');

  // Evaluating 4... Bc5 must ACCEPT as anti_hit (weak_branch: 0% winrate)
  const bc5Verdict = evaluateUserAntiMove({
    fenBefore: fenBefore4Black,
    fenAfter: fenAfterBc5,
    moveUci: 'f8c5',
    userColor: 'b',
    profile,
    precomputedLines: sfLines,
  });
  assert.equal(bc5Verdict.accepted, true);
  assert.equal(bc5Verdict.severity, 'anti_hit');
  assert.equal(bc5Verdict.bookStatus, 'weak_branch');
  assert.equal(bc5Verdict.oppWinRate, 0);

  // Evaluating 4... Be7 must ACCEPT as solid (main book, 20 cp loss <= 60)
  const be7Verdict = evaluateUserAntiMove({
    fenBefore: fenBefore4Black,
    fenAfter: fenAfterBe7,
    moveUci: 'f8e7',
    userColor: 'b',
    profile,
    precomputedLines: sfLines,
  });
  assert.equal(be7Verdict.accepted, true);
  assert.equal(be7Verdict.severity, 'solid');
  assert.equal(be7Verdict.bookStatus, 'main_book');

  // Opponent prepared branches at fenBefore4Black list Bc5, Be7, Nxe4 — and NOT d5
  const prepared = getOpponentPreparedBranches(profile, 'w', fenBefore4Black);
  assert.ok(prepared.some((p) => p.userMoveSan === 'Bc5' && p.oppWinRate === 0));
  assert.ok(prepared.some((p) => p.userMoveSan === 'Be7' && p.oppWinRate === 100));
  assert.equal(prepared.some((p) => p.userMoveSan === 'd5'), false);

  // Opponent book reply after 4... Bc5 is 5. Bg2 (book), whereas after 4... d5 is null (out of book!)
  const oppReplyBc5 = pickOpponentOpeningMove({
    fen: fenAfterBc5,
    ply: 8,
    profile,
    opponentColor: 'w',
    guideUci: trimmed.movesUci,
    onGuideTrack: false,
  });
  assert.equal(oppReplyBc5?.san, 'Bg2');
  assert.equal(oppReplyBc5?.source, 'book');

  const oppReplyD5 = pickOpponentOpeningMove({
    fen: fenAfterD5,
    ply: 8,
    profile,
    opponentColor: 'w',
    guideUci: trimmed.movesUci,
    onGuideTrack: false,
  });
  assert.equal(oppReplyD5, null, 'Expected null when opponent is taken out of book');
});

test('Chess.com import retries transient Cloudflare/mobile network failures and preserves partial archives', async () => {
  const origFetch = globalThis.fetch;
  clearExternalImportCache();
  try {
    let archiveAttempts = 0;
    let decAttempts = 0;
    let novAttempts = 0;
    const progressLog = [];

    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.endsWith('/games/archives')) {
        archiveAttempts++;
        // Simulate Cloudflare CORS-masked 429 / mobile TLS drop on attempt 1, succeed on attempt 2
        if (archiveAttempts === 1) {
          throw new TypeError('Failed to fetch');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            archives: [
              'https://api.chess.com/pub/player/mobiletest/games/2026/11',
              'https://api.chess.com/pub/player/mobiletest/games/2026/12',
            ],
          }),
        };
      }
      if (s.endsWith('/2026/12')) {
        decAttempts++;
        // Simulate 503 on first try, succeed on retry
        if (decAttempts === 1) {
          return { ok: false, status: 503, headers: new Headers(), json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            games: [
              {
                rules: 'chess',
                time_class: 'blitz',
                pgn: '[White "MobileTest"]\n[Black "Opp1"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 1-0',
              },
              {
                rules: 'chess',
                time_class: 'blitz',
                pgn: '[White "Opp2"]\n[Black "MobileTest"]\n[Result "0-1"]\n\n1. d4 d5 2. c4 e6 0-1',
              },
            ],
          }),
        };
      }
      if (s.endsWith('/2026/11')) {
        novAttempts++;
        // Permanently fail older month -> must NOT discard the 2 games already fetched from 2026/12!
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`Unexpected URL: ${s}`);
    };

    const games = await importExternalGames({
      platform: 'chesscom',
      username: 'MobileTest',
      maxGames: 25,
      timeoutMs: 300,
      maxRetries: 2,
      archiveDelayMs: 0,
      onProgress: (m) => progressLog.push(m),
    });

    assert.equal(archiveAttempts, 2, 'archives endpoint should recover on retry #2');
    assert.equal(decAttempts, 2, '2026/12 archive should recover from 503 on retry #2');
    assert.equal(novAttempts, 2, 'older archive should retry at most once once games are collected');
    assert.equal(games.length, 2, 'already-collected games must be preserved when an older archive fails');
    assert.ok(progressLog.some((m) => m.includes('повтор')), 'progress callback should report retries');
  } finally {
    globalThis.fetch = origFetch;
    clearExternalImportCache();
  }
});

test('uiPalette helpers and validateBackupSnapshot stay 100% backward-compatible with legacy & new backups', () => {
  assert.equal(isValidUiPalette('obsidian'), true);
  assert.equal(isValidUiPalette('arena'), true);
  assert.equal(isValidUiPalette('pulse'), true);
  assert.equal(isValidUiPalette('neon'), false);
  assert.equal(getUiPaletteMeta('arena').pairedBoard, 'emerald');
  assert.equal(getUiPaletteMeta('pulse').pairedBoard, 'slate');
  assert.equal(resolveThemeColor('dark', 'obsidian'), '#11100E');
  assert.equal(resolveThemeColor('light', 'pulse'), '#F1F5F9');

  const validGame = createEmptyGame();

  // 1. Legacy backup without uiPalette and dailyActivity must validate with zero skipped items
  const legacyPrefs = {
    theme: 'dark',
    boardTheme: 'walnut',
    notation: 'figurine',
    targetElo: 1400,
    engineDepth: 14,
    engineMultiPv: 3,
    overlays: { soundEnabled: true },
  };
  const legacyProfile = { ...DEFAULT_TRAINING_PROFILE };
  delete legacyProfile.dailyActivity;

  const legacySnap = validateBackupSnapshot({
    version: 3,
    games: [validGame],
    prefs: legacyPrefs,
    trainingProfile: legacyProfile,
  });
  assert.equal(legacySnap.skippedCount, 0);
  assert.equal(legacySnap.prefs?.uiPalette, 'obsidian');
  assert.equal(DEFAULT_PREFERENCES.overlays.showHangingPieces, false);
  assert.equal(legacySnap.prefs?.overlays.showHangingPieces, false);
  assert.deepEqual(legacySnap.trainingProfile?.dailyActivity, {});

  // 2. Modern backup with uiPalette + dailyActivity round-trips cleanly and strips bad keys
  const modernSnap = validateBackupSnapshot({
    version: 3,
    games: [validGame],
    prefs: { ...legacyPrefs, uiPalette: 'pulse' },
    trainingProfile: {
      ...DEFAULT_TRAINING_PROFILE,
      dailyActivity: {
        '2026-12-30': { tactics: 5, openings: 2, studies: 1, lessons: 0, analyzed: 1, xp: 160 },
        '2026-12-31': { tactics: -4, openings: 1.9, studies: NaN, lessons: 1, analyzed: 0, xp: 90 },
        'bad-date': { tactics: 1, openings: 0, studies: 0, lessons: 0, analyzed: 0, xp: 10 },
      },
    },
  });
  assert.equal(modernSnap.prefs?.uiPalette, 'pulse');
  assert.equal(modernSnap.skippedCount, 1); // only 'bad-date' dropped
  assert.deepEqual(modernSnap.trainingProfile?.dailyActivity?.['2026-12-30'], {
    tactics: 5,
    openings: 2,
    studies: 1,
    lessons: 0,
    analyzed: 1,
    xp: 160,
  });
  assert.deepEqual(modernSnap.trainingProfile?.dailyActivity?.['2026-12-31'], {
    tactics: 0,
    openings: 1,
    studies: 0,
    lessons: 1,
    analyzed: 0,
    xp: 90,
  });
});

test('dailyQuest computes local dates, XP awards, multi-day streaks, Mon..Sun chain, ranks, and 4-step Quest Path', () => {
  // Wednesday, Dec 30, 2026
  const wed = new Date(2026, 11, 30, 14, 0, 0);
  const tue = new Date(2026, 11, 29, 18, 0, 0);
  const mon = new Date(2026, 11, 28, 9, 0, 0);

  assert.equal(getLocalDateKey(wed), '2026-12-30');

  let profile = { ...DEFAULT_TRAINING_PROFILE, dailyActivity: {} };
  profile = recordDailyActivity(profile, 'tactics', { count: 2, now: mon });
  profile = recordDailyActivity(profile, 'openings', { now: tue });

  // Streak is still alive on Wednesday before today's first action (Mon + Tue = 2)
  assert.equal(computeDailyStreak(profile.dailyActivity, wed), 2);

  // Add Wednesday activity: 5 tactics (+60 XP) + 1 study (+50 XP) -> streak becomes 3
  profile = recordDailyActivity(profile, 'tactics', { count: 5, now: wed });
  profile = recordDailyActivity(profile, 'studies', { now: wed });
  assert.equal(computeDailyStreak(profile.dailyActivity, wed), 3);
  assert.equal(profile.dailyActivity['2026-12-30'].tactics, 5);
  assert.equal(profile.dailyActivity['2026-12-30'].studies, 1);
  assert.equal(profile.dailyActivity['2026-12-30'].xp, 110);

  // Monday..Sunday week chain
  const chain = getWeekActivityChain(profile.dailyActivity, wed);
  assert.equal(chain.length, 7);
  assert.equal(chain[0].label, 'Пн');
  assert.equal(chain[6].label, 'Вс');
  assert.equal(chain[0].done, true);
  assert.equal(chain[1].done, true);
  assert.equal(chain[2].done, true);
  assert.equal(chain[2].isToday, true);
  assert.equal(chain[3].done, false);
  assert.equal(chain[3].isFuture, true);

  // Rank thresholds
  assert.equal(getRankBySkillScore(20).shortTitle, 'Новичок');
  assert.equal(getRankBySkillScore(42).shortTitle, 'Разрядник');
  assert.equal(getRankBySkillScore(66).shortTitle, 'Кандидат');
  assert.equal(getRankBySkillScore(80).shortTitle, 'Мастер');
  assert.equal(getRankBySkillScore(95).shortTitle, 'Гроссмейстер');

  // 4-step Quest Path reflects real progress: step 1 & step 3 done -> next is step 2 (openings)
  const game = createEmptyGame();
  const plan = buildDailyQuestPlan({
    trainingProfile: profile,
    srsCards: [],
    woodpeckerSets: [],
    games: [game],
    now: wed,
  });
  assert.equal(plan.totalSteps, 4);
  assert.equal(plan.completedSteps, 2);
  assert.equal(plan.todayXp, 110);
  assert.equal(plan.xpGoal, 200);
  assert.equal(plan.steps[0].status, 'done');
  assert.equal(plan.steps[1].status, 'current');
  assert.equal(plan.steps[2].status, 'done');
  assert.equal(plan.steps[3].status, 'upcoming');
  assert.equal(plan.nextStep.stepNumber, 2);
  assert.equal(plan.ctaLabel, 'Продолжить шаг 2');

  // Gap of >1 day resets streak to 0
  const sat = new Date(2027, 0, 2, 12, 0, 0);
  assert.equal(computeDailyStreak(profile.dailyActivity, sat), 0);
});

test('createWakeLockController ref-counts consumers, re-acquires on visibilitychange/gesture, and releases cleanly', async () => {
  let visible = true;
  let requestCalls = 0;
  let releaseCalls = 0;
  let rejectNext = true;
  let visCb = null;
  let gestureCb = null;
  let activeSentinel = null;

  const ctrl = createWakeLockController({
    getWakeLock: () => ({
      async request(type) {
        assert.equal(type, 'screen');
        requestCalls += 1;
        if (rejectNext) {
          rejectNext = false;
          throw new Error('NotAllowedError');
        }
        let onRel = null;
        const sent = {
          released: false,
          async release() {
            this.released = true;
            releaseCalls += 1;
          },
          addEventListener(_t, fn) {
            onRel = fn;
          },
          removeEventListener() {
            onRel = null;
          },
          triggerOsRelease() {
            this.released = true;
            onRel?.();
          },
        };
        activeSentinel = sent;
        return sent;
      },
    }),
    isVisible: () => visible,
    addVisibilityListener: (fn) => {
      visCb = fn;
      return () => {
        visCb = null;
      };
    },
    addGestureListener: (fn) => {
      gestureCb = fn;
      return () => {
        gestureCb = null;
      };
    },
  });

  // 1. First acquire blocked by gesture policy -> schedules gesture retry
  const rel1 = ctrl.acquire();
  await Promise.resolve();
  assert.equal(ctrl.getActiveCount(), 1);
  assert.equal(requestCalls, 1);
  assert.equal(ctrl.hasLock(), false);
  assert.ok(gestureCb, 'gesture retry listener should be attached');

  // 2. User gesture succeeds and acquires lock
  gestureCb();
  await Promise.resolve();
  assert.equal(requestCalls, 2);
  assert.equal(ctrl.hasLock(), true);

  // 3. Second concurrent consumer shares existing lock without duplicate request
  const rel2 = ctrl.acquire();
  await Promise.resolve();
  assert.equal(ctrl.getActiveCount(), 2);
  assert.equal(requestCalls, 2);

  // 4. OS releases sentinel while tab hidden, then tab becomes visible -> auto re-acquires
  visible = false;
  activeSentinel.triggerOsRelease();
  await Promise.resolve();
  assert.equal(ctrl.hasLock(), false);
  visible = true;
  visCb?.();
  await Promise.resolve();
  assert.equal(requestCalls, 3);
  assert.equal(ctrl.hasLock(), true);

  // 5. Releasing first consumer keeps lock; releasing second releases sentinel & listeners
  rel1();
  await Promise.resolve();
  assert.equal(ctrl.getActiveCount(), 1);
  assert.equal(ctrl.hasLock(), true);
  assert.equal(releaseCalls, 0);

  rel2();
  await Promise.resolve();
  assert.equal(ctrl.getActiveCount(), 0);
  assert.equal(ctrl.hasLock(), false);
  assert.equal(releaseCalls, 1);
  assert.equal(visCb, null);
});
