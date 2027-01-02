import Dexie, { type Table } from 'dexie';
import { Chess } from 'chess.js';
import type {
  ArrowKind,
  BoardArrow,
  BoardCircle,
  BoardThemeId,
  Color,
  EcoMatch,
  GameRecord,
  MoveClassification,
  MoveNode,
  NotationMode,
  PieceSymbol,
  Square,
  ThemePreference,
  UiPaletteId,
  UserPreferences,
} from '../types/chess';
import type {
  BookMoveEntry,
  ColorRecordStats,
  ExternalAccountBinding,
  OpeningLineSummary,
  OpponentProfile,
  OpponentPuzzle,
  PhaseMetric,
  PhaseStats,
  TraitBullet,
} from '../types/scouting';
import type {
  DailyActivityEntry,
  OpeningBranch,
  OpeningRepertoire,
  SrsCard,
  TacticPuzzle,
  TrainingProfile,
  WoodpeckerSet,
} from '../types/training';
import { parseMultiPgn } from '../chess/pgnParser';
import { sanitizeWoodpeckerSet } from '../training/woodpecker';

export const APP_CACHE_NAME = 'chessforge-v1.2.2';
export const MAX_BACKUP_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB
const MAX_BACKUP_GAMES = 5000;
const MAX_BACKUP_OPPONENTS = 500;
const MAX_BACKUP_SRS = 10000;
const MAX_BACKUP_WOODPECKER = 200;

export interface StoredPrefRow {
  key: string;
  value: UserPreferences;
}

class ChessForgeDB extends Dexie {
  games!: Table<GameRecord, string>;
  preferences!: Table<StoredPrefRow, string>;
  opponents!: Table<OpponentProfile, string>;
  srsCards!: Table<SrsCard, string>;
  woodpeckerSets!: Table<WoodpeckerSet, string>;
  trainingProfile!: Table<TrainingProfile, string>;

  constructor() {
    super('ChessForgeDB');
    this.version(1).stores({
      games: 'id, white, black, source, importedAt, analyzed',
      preferences: 'key',
    });
    this.version(2).stores({
      games: 'id, white, black, source, importedAt, analyzed',
      preferences: 'key',
      opponents: 'id, name, isLegend, isSelf, updatedAt',
    });
    this.version(3).stores({
      games: 'id, white, black, source, importedAt, analyzed',
      preferences: 'key',
      opponents: 'id, name, isLegend, isSelf, updatedAt',
      srsCards: 'id, kind, refId, nextReviewAt',
      woodpeckerSets: 'id, createdAt',
      trainingProfile: 'key',
    });
  }
}

export const db = new ChessForgeDB();

export const DEFAULT_PREFERENCES: UserPreferences = {
  theme: 'dark',
  uiPalette: 'obsidian',
  boardTheme: 'walnut',
  notation: 'figurine',
  targetElo: 1400,
  engineDepth: 14,
  engineMultiPv: 3,
  overlays: {
    showEvalBar: true,
    showBestArrow: true,
    showThreatArrow: true,
    showHangingPieces: false,
    showControlHeatmap: false,
    showMoveBadges: true,
    showCoordinates: true,
    soundEnabled: true,
  },
};

const SEED_PGN = `[Event "Парижская опера"]
[Site "Paris FRA"]
[Date "1858.11.02"]
[White "Paul Morphy"]
[Black "Duke Karl / Count Isouard"]
[Result "1-0"]

1. e4 e5 2. Nf3 d6 3. d4 Bg4 { [%cal Gg4f3,Gd4e5] Ранняя связка без развития фигур королевского фланга. } 4. dxe5 Bxf3 (4... dxe5 5. Qxd8+ Kxd8 6. Nxe5 { Белые выигрывают пешку с отличной позицией. }) 5. Qxf3 dxe5 6. Bc4 Nf6 { [%cal Gf3b3,Gc4f7] } 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5! { [%cal Gb5c7,Gc4b5] Классическая жертва коня за разрушение фланга и темпы развития. } 10... cxb5 11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7! Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+!! Nxb8 17. Rd8# 1-0

[Event "Матч на первенство мира"]
[Site "Moscow URS"]
[Date "1960.03.26"]
[White "Mikhail Tal"]
[Black "Mikhail Botvinnik"]
[Result "1-0"]

1. e4 c5 2. Nf3 Nc6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 d6 6. Bg5 e6 7. Qd2 Be7 8. O-O-O O-O 9. f4 Nxd4 10. Qxd4 Qa5 11. Bc4 Bd7 12. e5 dxe5 13. fxe5 Bc6 14. Bd2 Nd7 15. Nd5 Qc5 16. Nxe7+ Qxe7 17. Rhe1 Rfd8 18. Qg4 Nf8 19. h4 Qc5 20. a3 Rd4 21. Bb4 Rxg4 22. Bxc5 Rxc4 23. Bd6 1-0`;

export async function loadPreferences(): Promise<UserPreferences> {
  try {
    const row = await db.preferences.get('user');
    if (row?.value) {
      return sanitizePreferences(row.value);
    }
  } catch {
    // IndexedDB unavailable
  }
  return DEFAULT_PREFERENCES;
}

export async function savePreferences(prefs: UserPreferences): Promise<void> {
  try {
    await db.preferences.put({ key: 'user', value: prefs });
  } catch {
    // ignore
  }
}

export async function ensureSeedGames(): Promise<GameRecord[]> {
  try {
    const count = await db.games.count();
    if (count === 0) {
      const seeded = parseMultiPgn(SEED_PGN, 'legend');
      if (seeded.length > 0) {
        await db.games.bulkPut(seeded);
      }
      return seeded;
    }
    return await db.games.orderBy('importedAt').reverse().toArray();
  } catch {
    return parseMultiPgn(SEED_PGN, 'legend');
  }
}

export async function listGames(): Promise<GameRecord[]> {
  try {
    return await db.games.orderBy('importedAt').reverse().toArray();
  } catch {
    return [];
  }
}

export async function saveGame(game: GameRecord): Promise<void> {
  try {
    await db.games.put(game);
  } catch {
    // ignore storage quota/unavailable errors
  }
}

export async function saveGamesBulk(games: GameRecord[]): Promise<void> {
  try {
    await db.games.bulkPut(games);
  } catch {
    // ignore
  }
}

export async function deleteGame(id: string): Promise<void> {
  try {
    await db.games.delete(id);
  } catch {
    // ignore
  }
}

export async function listOpponents(): Promise<OpponentProfile[]> {
  try {
    return await db.opponents.orderBy('updatedAt').reverse().toArray();
  } catch {
    return [];
  }
}

export async function saveOpponent(profile: OpponentProfile): Promise<void> {
  try {
    await db.opponents.put(profile);
  } catch {
    // ignore
  }
}

export async function saveOpponentsBulk(profiles: OpponentProfile[]): Promise<void> {
  try {
    await db.opponents.bulkPut(profiles);
  } catch {
    // ignore
  }
}

export async function deleteOpponent(id: string): Promise<void> {
  try {
    await db.opponents.delete(id);
  } catch {
    // ignore
  }
}

export const DEFAULT_TRAINING_PROFILE: TrainingProfile = {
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
  dailyActivity: {},
  updatedAt: Date.now(),
};

export async function loadTrainingProfile(): Promise<TrainingProfile> {
  try {
    const row = await db.trainingProfile.get('default');
    if (row) return sanitizeTrainingProfile(row).profile;
  } catch {
    // ignore
  }
  return { ...DEFAULT_TRAINING_PROFILE };
}

export async function saveTrainingProfile(profile: TrainingProfile): Promise<void> {
  try {
    await db.trainingProfile.put({ ...profile, key: 'default', updatedAt: Date.now() });
  } catch {
    // ignore
  }
}

export async function listSrsCards(): Promise<SrsCard[]> {
  try {
    return await db.srsCards.toArray();
  } catch {
    return [];
  }
}

export async function saveSrsCard(card: SrsCard): Promise<void> {
  try {
    await db.srsCards.put(card);
  } catch {
    // ignore
  }
}

export async function saveSrsCardsBulk(cards: SrsCard[]): Promise<void> {
  try {
    await db.srsCards.bulkPut(cards);
  } catch {
    // ignore
  }
}

export async function listWoodpeckerSets(): Promise<WoodpeckerSet[]> {
  try {
    const sets = await db.woodpeckerSets.orderBy('createdAt').reverse().toArray();
    return sets.map((s) => sanitizeWoodpeckerSet(s));
  } catch {
    return [];
  }
}

export async function saveWoodpeckerSet(set: WoodpeckerSet): Promise<void> {
  try {
    await db.woodpeckerSets.put(set);
  } catch {
    // ignore
  }
}

export async function deleteWoodpeckerSet(id: string): Promise<void> {
  try {
    await db.woodpeckerSets.delete(id);
  } catch {
    // ignore
  }
}

// ============================================================================
// Backup Export, Validation & Atomic Transactional Restore (Strictly BYOK-free)
// ============================================================================

export interface ValidatedBackupSnapshot {
  games: GameRecord[];
  prefs?: UserPreferences;
  opponents?: OpponentProfile[];
  trainingProfile?: TrainingProfile;
  srsCards?: SrsCard[];
  woodpeckerSets?: WoodpeckerSet[];
  skippedCount: number;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function stripDangerousKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item)) as unknown as T;
  }
  if (isPlainRecord(value)) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      clean[k] = stripDangerousKeys(v);
    }
    return clean as T;
  }
  return value;
}

function clampNum(v: unknown, fallback: number, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function strArr(v: unknown, maxLen = 5000): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === 'string' && item.trim() && !seen.has(item)) {
      seen.add(item);
      out.push(item);
      if (out.length >= maxLen) break;
    }
  }
  return out;
}

function sanitizePreferences(raw: unknown): UserPreferences {
  if (!isPlainRecord(raw)) return { ...DEFAULT_PREFERENCES, overlays: { ...DEFAULT_PREFERENCES.overlays } };
  const theme: ThemePreference =
    raw.theme === 'light' || raw.theme === 'system' || raw.theme === 'dark'
      ? raw.theme
      : DEFAULT_PREFERENCES.theme;
  const uiPalette: UiPaletteId =
    raw.uiPalette === 'obsidian' || raw.uiPalette === 'arena' || raw.uiPalette === 'pulse'
      ? raw.uiPalette
      : 'obsidian';
  const boardTheme: BoardThemeId =
    raw.boardTheme === 'slate' || raw.boardTheme === 'emerald' || raw.boardTheme === 'walnut'
      ? raw.boardTheme
      : DEFAULT_PREFERENCES.boardTheme;
  const notation: NotationMode =
    raw.notation === 'ru' || raw.notation === 'en' || raw.notation === 'figurine'
      ? raw.notation
      : DEFAULT_PREFERENCES.notation;
  const rawOv = isPlainRecord(raw.overlays) ? raw.overlays : {};
  const boolOr = (key: keyof UserPreferences['overlays']) =>
    typeof rawOv[key] === 'boolean' ? (rawOv[key] as boolean) : DEFAULT_PREFERENCES.overlays[key];

  return {
    theme,
    uiPalette,
    boardTheme,
    notation,
    targetElo: Math.round(clampNum(raw.targetElo, DEFAULT_PREFERENCES.targetElo, 800, 2600)),
    engineDepth: Math.round(clampNum(raw.engineDepth, DEFAULT_PREFERENCES.engineDepth, 6, 24)),
    engineMultiPv: Math.round(clampNum(raw.engineMultiPv, DEFAULT_PREFERENCES.engineMultiPv, 1, 5)),
    overlays: {
      showEvalBar: boolOr('showEvalBar'),
      showBestArrow: boolOr('showBestArrow'),
      showThreatArrow: boolOr('showThreatArrow'),
      showHangingPieces: boolOr('showHangingPieces'),
      showControlHeatmap: boolOr('showControlHeatmap'),
      showMoveBadges: boolOr('showMoveBadges'),
      showCoordinates: boolOr('showCoordinates'),
      soundEnabled: boolOr('soundEnabled'),
    },
  };
}

const SQUARE_RE = /^[a-h][1-8]$/;
const UCI_MOVE_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
const MAX_GAME_NODES = 10_000;
const VALID_ARROW_KINDS = new Set<ArrowKind>(['best', 'threat', 'plan', 'opponent', 'user']);
const VALID_CLASSIFICATIONS = new Set<MoveClassification>([
  'brilliant',
  'great',
  'best',
  'excellent',
  'good',
  'book',
  'inaccuracy',
  'mistake',
  'blunder',
]);
const VALID_PROMOTIONS = new Set<PieceSymbol>(['q', 'r', 'b', 'n']);
const VALID_GAME_SOURCES = new Set<GameRecord['source']>([
  'pgn',
  'lichess',
  'chesscom',
  'editor',
  'legend',
]);

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isNonEmptyStr(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isColor(v: unknown): v is Color {
  return v === 'w' || v === 'b';
}

function isValidFenString(fen: unknown): fen is string {
  if (!isNonEmptyStr(fen)) return false;
  try {
    new Chess(fen);
    return true;
  } catch {
    return false;
  }
}

function sanitizeTacticPuzzle(raw: unknown): TacticPuzzle | null {
  if (!isPlainRecord(raw)) return null;
  if (!isNonEmptyStr(raw.id)) return null;
  if (!isValidFenString(raw.fen)) return null;
  if (!Array.isArray(raw.moves) || raw.moves.length === 0) return null;
  const moves: string[] = [];
  for (const m of raw.moves) {
    if (typeof m !== 'string' || !UCI_MOVE_RE.test(m)) return null;
    moves.push(m);
  }
  if (!Array.isArray(raw.themes)) return null;
  const themes: string[] = [];
  for (const t of raw.themes) {
    if (!isNonEmptyStr(t)) return null;
    themes.push(t.trim());
  }
  const hasSetupMove = typeof raw.hasSetupMove === 'boolean' ? raw.hasSetupMove : false;
  if (hasSetupMove && moves.length < 2) return null;
  const rating = isFiniteNum(raw.rating)
    ? Math.round(clampNum(raw.rating, 1400, 400, 3200))
    : 1400;
  const source: TacticPuzzle['source'] =
    raw.source === 'lichess' || raw.source === 'pgn_blunder' ? raw.source : 'pgn_blunder';

  return {
    id: raw.id.trim(),
    fen: raw.fen.trim(),
    moves,
    hasSetupMove,
    rating,
    themes,
    source,
    label: typeof raw.label === 'string' ? raw.label : undefined,
  };
}

function sanitizeOpeningBranch(raw: unknown): OpeningBranch | null {
  if (!isPlainRecord(raw)) return null;
  if (!isNonEmptyStr(raw.id) || !isNonEmptyStr(raw.name) || !isNonEmptyStr(raw.fenEnd)) return null;
  if (!Array.isArray(raw.movesSan) || !Array.isArray(raw.movesUci)) return null;
  if (raw.movesSan.length === 0 || raw.movesSan.length !== raw.movesUci.length) return null;

  const movesSan: string[] = [];
  const movesUci: string[] = [];
  for (let i = 0; i < raw.movesSan.length; i++) {
    const san = raw.movesSan[i];
    const uci = raw.movesUci[i];
    if (!isNonEmptyStr(san) || typeof uci !== 'string' || !UCI_MOVE_RE.test(uci)) return null;
    movesSan.push(san);
    movesUci.push(uci);
  }

  let annotations: Record<number, string> | undefined;
  if (isPlainRecord(raw.annotations)) {
    annotations = {};
    for (const [k, v] of Object.entries(raw.annotations)) {
      const idx = Number(k);
      if (Number.isInteger(idx) && idx >= 0 && typeof v === 'string') {
        annotations[idx] = v;
      }
    }
  }

  return {
    id: raw.id.trim(),
    name: raw.name.trim(),
    movesSan,
    movesUci,
    fenEnd: raw.fenEnd.trim(),
    plan: typeof raw.plan === 'string' ? raw.plan : '',
    trapNote: typeof raw.trapNote === 'string' ? raw.trapNote : undefined,
    annotations,
  };
}

function sanitizeOpeningRepertoire(raw: unknown): OpeningRepertoire | null {
  if (!isPlainRecord(raw)) return null;
  if (!isNonEmptyStr(raw.id) || !isNonEmptyStr(raw.name)) return null;
  if (!isColor(raw.side)) return null;
  if (!Array.isArray(raw.branches) || raw.branches.length === 0) return null;

  const branches: OpeningBranch[] = [];
  const seenBranch = new Set<string>();
  for (const b of raw.branches) {
    const cleanB = sanitizeOpeningBranch(b);
    if (!cleanB || seenBranch.has(cleanB.id)) return null;
    seenBranch.add(cleanB.id);
    branches.push(cleanB);
  }

  const level: OpeningRepertoire['level'] =
    raw.level === 'base' || raw.level === 'intermediate' || raw.level === 'advanced'
      ? raw.level
      : 'intermediate';

  return {
    id: raw.id.trim(),
    ecoCode: typeof raw.ecoCode === 'string' && raw.ecoCode.trim() ? raw.ecoCode.trim() : 'PGN',
    name: raw.name.trim(),
    side: raw.side,
    level,
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    keyPlans: Array.isArray(raw.keyPlans) ? strArr(raw.keyPlans, 50) : [],
    branches,
    isCustom: raw.isCustom === undefined ? true : Boolean(raw.isCustom),
  };
}

function sanitizeTrainingProfile(raw: unknown): { profile: TrainingProfile; droppedCount: number } {
  if (!isPlainRecord(raw)) {
    return {
      profile: { ...DEFAULT_TRAINING_PROFILE, updatedAt: Date.now() },
      droppedCount: 0,
    };
  }
  const clean = stripDangerousKeys(raw);
  let droppedCount = 0;

  const customPuzzles: TacticPuzzle[] = [];
  if (Array.isArray(clean.customPuzzles)) {
    const seen = new Set<string>();
    for (const item of clean.customPuzzles.slice(0, 2000)) {
      const p = sanitizeTacticPuzzle(item);
      if (!p || seen.has(p.id)) {
        droppedCount++;
        continue;
      }
      seen.add(p.id);
      customPuzzles.push(p);
    }
  }

  const customOpenings: OpeningRepertoire[] = [];
  if (Array.isArray(clean.customOpenings)) {
    const seen = new Set<string>();
    for (const item of clean.customOpenings.slice(0, 200)) {
      const o = sanitizeOpeningRepertoire(item);
      if (!o || seen.has(o.id)) {
        droppedCount++;
        continue;
      }
      seen.add(o.id);
      customOpenings.push(o);
    }
  }

  const dailyActivity: Record<string, DailyActivityEntry> = {};
  if (isPlainRecord(clean.dailyActivity)) {
    const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
    let kept = 0;
    for (const [dateKey, entry] of Object.entries(clean.dailyActivity)) {
      if (kept >= 1500) break;
      if (!DATE_KEY_RE.test(dateKey) || !isPlainRecord(entry)) {
        droppedCount++;
        continue;
      }
      dailyActivity[dateKey] = {
        tactics: Math.floor(clampNum(entry.tactics, 0, 0, 100_000)),
        openings: Math.floor(clampNum(entry.openings, 0, 0, 100_000)),
        studies: Math.floor(clampNum(entry.studies, 0, 0, 100_000)),
        lessons: Math.floor(clampNum(entry.lessons, 0, 0, 100_000)),
        analyzed: Math.floor(clampNum(entry.analyzed, 0, 0, 100_000)),
        xp: Math.floor(clampNum(entry.xp, 0, 0, 1_000_000)),
      };
      kept++;
    }
  }

  return {
    profile: {
      key: 'default',
      puzzleRating: Math.round(
        clampNum(clean.puzzleRating, DEFAULT_TRAINING_PROFILE.puzzleRating, 600, 2600)
      ),
      puzzleRd: Math.round(clampNum(clean.puzzleRd, DEFAULT_TRAINING_PROFILE.puzzleRd, 55, 350)),
      solvedCount: Math.floor(clampNum(clean.solvedCount, 0, 0, 1_000_000)),
      failedCount: Math.floor(clampNum(clean.failedCount, 0, 0, 1_000_000)),
      streak: Math.floor(clampNum(clean.streak, 0, 0, 1_000_000)),
      bestStreak: Math.floor(clampNum(clean.bestStreak, 0, 0, 1_000_000)),
      solvedPuzzleIds: strArr(clean.solvedPuzzleIds, 20000),
      completedLessonIds: strArr(clean.completedLessonIds, 500),
      completedStudyIds: strArr(clean.completedStudyIds, 500),
      customPuzzles,
      customOpenings,
      dailyActivity,
      updatedAt: clampNum(clean.updatedAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
    },
    droppedCount,
  };
}

function sanitizeBoardArrow(raw: unknown): BoardArrow | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.from !== 'string' || !SQUARE_RE.test(raw.from)) return null;
  if (typeof raw.to !== 'string' || !SQUARE_RE.test(raw.to)) return null;
  if (typeof raw.kind !== 'string' || !VALID_ARROW_KINDS.has(raw.kind as ArrowKind)) return null;
  return {
    from: raw.from as Square,
    to: raw.to as Square,
    kind: raw.kind as ArrowKind,
    color: typeof raw.color === 'string' ? raw.color : undefined,
    label: typeof raw.label === 'string' ? raw.label : undefined,
  };
}

function sanitizeBoardCircle(raw: unknown): BoardCircle | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.square !== 'string' || !SQUARE_RE.test(raw.square)) return null;
  if (!isNonEmptyStr(raw.color)) return null;
  return {
    square: raw.square as Square,
    color: raw.color,
  };
}

function sanitizeMoveNode(
  raw: unknown,
  nodeId: string,
  expectedParentId: string | null
): MoveNode | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.id !== nodeId) return null;
  if (expectedParentId === null) {
    if (raw.parentId !== null) return null;
  } else if (raw.parentId !== expectedParentId) {
    return null;
  }
  if (!isNonEmptyStr(raw.fen) || raw.fen.trim().split(/\s+/).length < 4) return null;
  if (!isNonEmptyStr(raw.fenBefore) || raw.fenBefore.trim().split(/\s+/).length < 4) return null;
  if (!isFiniteNum(raw.ply) || !Number.isInteger(raw.ply) || raw.ply < 0) return null;
  if (!isFiniteNum(raw.moveNumber) || !Number.isInteger(raw.moveNumber) || raw.moveNumber < 1) {
    return null;
  }
  if (!isColor(raw.color)) return null;
  if (typeof raw.san !== 'string' || typeof raw.uci !== 'string') return null;
  if (!Array.isArray(raw.children)) return null;
  if (!Array.isArray(raw.nags)) return null;
  if (!Array.isArray(raw.arrows)) return null;
  if (!Array.isArray(raw.circles)) return null;

  const children: string[] = [];
  const seenChild = new Set<string>();
  for (const cid of raw.children) {
    if (!isNonEmptyStr(cid) || seenChild.has(cid)) return null;
    seenChild.add(cid);
    children.push(cid);
  }

  const nags: number[] = [];
  for (const nag of raw.nags) {
    if (!isFiniteNum(nag) || !Number.isInteger(nag) || nag < 0 || nag > 255) return null;
    nags.push(nag);
  }

  const arrows: BoardArrow[] = [];
  for (const a of raw.arrows) {
    const cleanA = sanitizeBoardArrow(a);
    if (!cleanA) return null;
    arrows.push(cleanA);
  }

  const circles: BoardCircle[] = [];
  for (const c of raw.circles) {
    const cleanC = sanitizeBoardCircle(c);
    if (!cleanC) return null;
    circles.push(cleanC);
  }

  const node: MoveNode = {
    id: nodeId,
    ply: raw.ply,
    moveNumber: raw.moveNumber,
    color: raw.color,
    san: raw.san,
    uci: raw.uci,
    fen: raw.fen.trim(),
    fenBefore: raw.fenBefore.trim(),
    nags,
    arrows,
    circles,
    parentId: expectedParentId,
    children,
  };

  if (typeof raw.from === 'string' && SQUARE_RE.test(raw.from)) node.from = raw.from as Square;
  if (typeof raw.to === 'string' && SQUARE_RE.test(raw.to)) node.to = raw.to as Square;
  if (typeof raw.promotion === 'string' && VALID_PROMOTIONS.has(raw.promotion as PieceSymbol)) {
    node.promotion = raw.promotion as PieceSymbol;
  }
  if (typeof raw.comment === 'string') node.comment = raw.comment;
  if (isFiniteNum(raw.evalCp)) node.evalCp = raw.evalCp;
  if (isFiniteNum(raw.evalMate)) node.evalMate = raw.evalMate;
  if (typeof raw.bestMoveUci === 'string') node.bestMoveUci = raw.bestMoveUci;
  if (typeof raw.bestMoveSan === 'string') node.bestMoveSan = raw.bestMoveSan;
  if (Array.isArray(raw.bestLineSan) && raw.bestLineSan.every((s) => typeof s === 'string')) {
    node.bestLineSan = raw.bestLineSan as string[];
  }
  if (isFiniteNum(raw.cpLoss)) node.cpLoss = raw.cpLoss;
  if (
    typeof raw.classification === 'string' &&
    VALID_CLASSIFICATIONS.has(raw.classification as MoveClassification)
  ) {
    node.classification = raw.classification as MoveClassification;
  }
  if (typeof raw.explanation === 'string') node.explanation = raw.explanation;
  if (Array.isArray(raw.motifs) && raw.motifs.every((s) => typeof s === 'string')) {
    node.motifs = raw.motifs as string[];
  }

  return node;
}

function sanitizeGameRecord(raw: unknown): GameRecord | null {
  if (!isPlainRecord(raw)) return null;
  if (!isNonEmptyStr(raw.id) || !isNonEmptyStr(raw.rootId)) return null;
  if (!isValidFenString(raw.initialFen)) return null;
  if (!isPlainRecord(raw.nodes)) return null;

  const rawNodes = raw.nodes;
  const totalNodeKeys = Object.keys(rawNodes);
  if (totalNodeKeys.length === 0 || totalNodeKeys.length > MAX_GAME_NODES) return null;
  if (!Object.hasOwn(rawNodes, raw.rootId)) return null;

  // Iterative DFS from rootId verifying strict tree structure (acyclic, single parent, valid MoveNodes)
  const cleanNodes: Record<string, MoveNode> = {};
  const visited = new Set<string>();
  const stack: Array<{ id: string; parentId: string | null }> = [{ id: raw.rootId, parentId: null }];

  while (stack.length > 0) {
    const item = stack.pop()!;
    if (visited.has(item.id)) {
      // Cycle or shared DAG node detected -> reject corrupted game tree
      return null;
    }
    if (!Object.hasOwn(rawNodes, item.id)) return null;

    const cleanNode = sanitizeMoveNode(rawNodes[item.id], item.id, item.parentId);
    if (!cleanNode) return null;

    visited.add(item.id);
    cleanNodes[item.id] = cleanNode;

    for (let i = cleanNode.children.length - 1; i >= 0; i--) {
      const childId = cleanNode.children[i];
      if (!Object.hasOwn(rawNodes, childId)) return null;
      if (visited.has(childId)) return null;
      stack.push({ id: childId, parentId: item.id });
    }
  }

  // Reject detached cyclic islands or malformed orphan nodes
  if (visited.size !== totalNodeKeys.length) return null;

  // Validate mainlineIds: non-empty, starts at rootId, no duplicates, valid edge chain
  if (!Array.isArray(raw.mainlineIds) || raw.mainlineIds.length === 0) return null;
  if (raw.mainlineIds[0] !== raw.rootId) return null;
  const mainlineIds: string[] = [];
  const seenMain = new Set<string>();
  for (let i = 0; i < raw.mainlineIds.length; i++) {
    const id = raw.mainlineIds[i];
    if (typeof id !== 'string' || !visited.has(id) || seenMain.has(id)) return null;
    if (i > 0 && !cleanNodes[mainlineIds[i - 1]].children.includes(id)) return null;
    seenMain.add(id);
    mainlineIds.push(id);
  }

  const headers: Record<string, string> = {};
  if (isPlainRecord(raw.headers)) {
    for (const [k, v] of Object.entries(raw.headers)) {
      if (typeof v === 'string') headers[k] = v;
    }
  }

  let eco: EcoMatch | undefined;
  if (
    isPlainRecord(raw.eco) &&
    isNonEmptyStr(raw.eco.code) &&
    isNonEmptyStr(raw.eco.name) &&
    isFiniteNum(raw.eco.ply)
  ) {
    eco = {
      code: raw.eco.code,
      name: raw.eco.name,
      ruName: typeof raw.eco.ruName === 'string' ? raw.eco.ruName : undefined,
      epd: typeof raw.eco.epd === 'string' ? raw.eco.epd : undefined,
      pgn: typeof raw.eco.pgn === 'string' ? raw.eco.pgn : undefined,
      ply: Math.max(0, Math.floor(raw.eco.ply)),
    };
  }

  const source: GameRecord['source'] =
    typeof raw.source === 'string' && VALID_GAME_SOURCES.has(raw.source as GameRecord['source'])
      ? (raw.source as GameRecord['source'])
      : 'pgn';

  return {
    id: raw.id.trim(),
    title: isNonEmptyStr(raw.title) ? raw.title : 'Партия',
    white: isNonEmptyStr(raw.white) ? raw.white : 'Белые',
    black: isNonEmptyStr(raw.black) ? raw.black : 'Чёрные',
    whiteElo: isFiniteNum(raw.whiteElo) ? raw.whiteElo : undefined,
    blackElo: isFiniteNum(raw.blackElo) ? raw.blackElo : undefined,
    result: typeof raw.result === 'string' ? raw.result : '*',
    date: typeof raw.date === 'string' ? raw.date : '????.??.??',
    event: typeof raw.event === 'string' ? raw.event : 'Анализ партии',
    site: typeof raw.site === 'string' ? raw.site : undefined,
    headers,
    initialFen: raw.initialFen.trim(),
    rootId: raw.rootId,
    nodes: cleanNodes,
    mainlineIds,
    eco,
    source,
    importedAt: clampNum(raw.importedAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
    analyzed: typeof raw.analyzed === 'boolean' ? raw.analyzed : undefined,
    whiteAccuracy: isFiniteNum(raw.whiteAccuracy) ? raw.whiteAccuracy : undefined,
    blackAccuracy: isFiniteNum(raw.blackAccuracy) ? raw.blackAccuracy : undefined,
    rawPgn: typeof raw.rawPgn === 'string' ? raw.rawPgn : '',
    tags: Array.isArray(raw.tags) ? strArr(raw.tags, 100) : undefined,
  };
}

function sanitizeColorStats(raw: unknown): ColorRecordStats | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isFiniteNum(raw.games) ||
    !isFiniteNum(raw.wins) ||
    !isFiniteNum(raw.draws) ||
    !isFiniteNum(raw.losses) ||
    !isFiniteNum(raw.winRate)
  ) {
    return null;
  }
  return {
    games: Math.max(0, Math.floor(raw.games)),
    wins: Math.max(0, Math.floor(raw.wins)),
    draws: Math.max(0, Math.floor(raw.draws)),
    losses: Math.max(0, Math.floor(raw.losses)),
    winRate: clampNum(raw.winRate, 50, 0, 100),
  };
}

function sanitizePhaseMetric(raw: unknown): PhaseMetric | null {
  if (!isPlainRecord(raw)) return null;
  if (
    !isFiniteNum(raw.moveCount) ||
    !isFiniteNum(raw.blunders) ||
    !isFiniteNum(raw.mistakes) ||
    !isFiniteNum(raw.inaccuracies)
  ) {
    return null;
  }
  return {
    moveCount: Math.max(0, Math.floor(raw.moveCount)),
    avgCpLoss: isFiniteNum(raw.avgCpLoss) ? Math.max(0, raw.avgCpLoss) : undefined,
    accuracy: isFiniteNum(raw.accuracy) ? clampNum(raw.accuracy, 0, 0, 100) : undefined,
    blunders: Math.max(0, Math.floor(raw.blunders)),
    mistakes: Math.max(0, Math.floor(raw.mistakes)),
    inaccuracies: Math.max(0, Math.floor(raw.inaccuracies)),
  };
}

function sanitizePhaseStats(raw: unknown): PhaseStats | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.hasEngineData !== 'boolean') return null;
  const opening = sanitizePhaseMetric(raw.opening);
  const middlegame = sanitizePhaseMetric(raw.middlegame);
  const endgame = sanitizePhaseMetric(raw.endgame);
  if (!opening || !middlegame || !endgame) return null;
  return {
    opening,
    middlegame,
    endgame,
    hasEngineData: raw.hasEngineData,
  };
}

function sanitizeOpeningBook(raw: unknown): Record<string, BookMoveEntry[]> | null {
  if (!isPlainRecord(raw)) return null;
  const out: Record<string, BookMoveEntry[]> = {};
  for (const [fenKey, entries] of Object.entries(raw)) {
    if (!Array.isArray(entries)) return null;
    const cleanEntries: BookMoveEntry[] = [];
    for (const e of entries) {
      if (
        !isPlainRecord(e) ||
        typeof e.uci !== 'string' ||
        !UCI_MOVE_RE.test(e.uci) ||
        !isNonEmptyStr(e.san) ||
        !isFiniteNum(e.count) ||
        !isFiniteNum(e.wins) ||
        !isFiniteNum(e.draws) ||
        !isFiniteNum(e.losses) ||
        !isFiniteNum(e.winRate)
      ) {
        return null;
      }
      cleanEntries.push({
        uci: e.uci,
        san: e.san,
        count: Math.max(0, Math.floor(e.count)),
        wins: Math.max(0, Math.floor(e.wins)),
        draws: Math.max(0, Math.floor(e.draws)),
        losses: Math.max(0, Math.floor(e.losses)),
        winRate: clampNum(e.winRate, 50, 0, 100),
        avgCpLoss: isFiniteNum(e.avgCpLoss) ? Math.max(0, e.avgCpLoss) : undefined,
      });
    }
    out[fenKey] = cleanEntries;
  }
  return out;
}

function sanitizeOpeningLineSummaries(raw: unknown): OpeningLineSummary[] | null {
  if (!Array.isArray(raw)) return null;
  const out: OpeningLineSummary[] = [];
  for (const item of raw) {
    if (
      !isPlainRecord(item) ||
      !isNonEmptyStr(item.id) ||
      typeof item.ecoCode !== 'string' ||
      !isNonEmptyStr(item.name) ||
      !isColor(item.playerColor) ||
      !isFiniteNum(item.gamesCount) ||
      !isFiniteNum(item.winRate) ||
      typeof item.isWeakness !== 'boolean' ||
      typeof item.isStrength !== 'boolean' ||
      !Array.isArray(item.movesSan) ||
      !item.movesSan.every((s) => typeof s === 'string') ||
      !Array.isArray(item.movesUci) ||
      !item.movesUci.every((s) => typeof s === 'string') ||
      typeof item.fenEnd !== 'string' ||
      typeof item.antiPlan !== 'string'
    ) {
      return null;
    }
    out.push({
      id: item.id,
      ecoCode: item.ecoCode,
      name: item.name,
      ruName: typeof item.ruName === 'string' ? item.ruName : undefined,
      playerColor: item.playerColor,
      gamesCount: Math.max(0, Math.floor(item.gamesCount)),
      winRate: clampNum(item.winRate, 50, 0, 100),
      avgCpLoss: isFiniteNum(item.avgCpLoss) ? Math.max(0, item.avgCpLoss) : undefined,
      isWeakness: item.isWeakness,
      isStrength: item.isStrength,
      movesSan: item.movesSan as string[],
      movesUci: item.movesUci as string[],
      fenEnd: item.fenEnd,
      antiPlan: item.antiPlan,
    });
  }
  return out;
}

function sanitizeTraitBullets(raw: unknown): TraitBullet[] | null {
  if (!Array.isArray(raw)) return null;
  const out: TraitBullet[] = [];
  for (const item of raw) {
    if (
      !isPlainRecord(item) ||
      typeof item.title !== 'string' ||
      typeof item.detail !== 'string' ||
      (item.kind !== 'strength' && item.kind !== 'weakness')
    ) {
      return null;
    }
    out.push({
      title: item.title,
      detail: item.detail,
      metric: typeof item.metric === 'string' ? item.metric : undefined,
      kind: item.kind,
      sampleGameId: typeof item.sampleGameId === 'string' ? item.sampleGameId : undefined,
      samplePly: isFiniteNum(item.samplePly) ? item.samplePly : undefined,
    });
  }
  return out;
}

function sanitizeOpponentPuzzles(raw: unknown): OpponentPuzzle[] | null {
  if (!Array.isArray(raw)) return null;
  const out: OpponentPuzzle[] = [];
  for (const item of raw) {
    if (
      !isPlainRecord(item) ||
      !isNonEmptyStr(item.id) ||
      (item.kind !== 'punish' && item.kind !== 'defend' && item.kind !== 'self_blunder') ||
      !isNonEmptyStr(item.fen) ||
      !isColor(item.sideToMove) ||
      typeof item.bestMoveUci !== 'string' ||
      !UCI_MOVE_RE.test(item.bestMoveUci) ||
      !isNonEmptyStr(item.bestMoveSan) ||
      !Array.isArray(item.pvSan) ||
      !item.pvSan.every((s) => typeof s === 'string') ||
      !isFiniteNum(item.cpSwing) ||
      typeof item.gameTitle !== 'string' ||
      !isFiniteNum(item.moveNumber) ||
      typeof item.hint !== 'string'
    ) {
      return null;
    }
    out.push({
      id: item.id,
      kind: item.kind,
      fen: item.fen,
      sideToMove: item.sideToMove,
      opponentMoveSan: typeof item.opponentMoveSan === 'string' ? item.opponentMoveSan : undefined,
      opponentMoveFrom:
        typeof item.opponentMoveFrom === 'string' && SQUARE_RE.test(item.opponentMoveFrom)
          ? (item.opponentMoveFrom as Square)
          : undefined,
      opponentMoveTo:
        typeof item.opponentMoveTo === 'string' && SQUARE_RE.test(item.opponentMoveTo)
          ? (item.opponentMoveTo as Square)
          : undefined,
      bestMoveUci: item.bestMoveUci,
      bestMoveSan: item.bestMoveSan,
      pvSan: item.pvSan as string[],
      cpSwing: item.cpSwing,
      gameTitle: item.gameTitle,
      moveNumber: Math.max(1, Math.floor(item.moveNumber)),
      hint: item.hint,
      solved: typeof item.solved === 'boolean' ? item.solved : undefined,
    });
  }
  return out;
}

function sanitizeOpponentProfile(raw: unknown): OpponentProfile | null {
  if (!isPlainRecord(raw)) return null;
  if (!isNonEmptyStr(raw.id) || !isNonEmptyStr(raw.name)) return null;
  if (!isPlainRecord(raw.styleDna)) return null;
  const dna = raw.styleDna;
  if (
    !isFiniteNum(dna.aggression) ||
    !isFiniteNum(dna.trades) ||
    !isFiniteNum(dna.tacticalRisk) ||
    !isFiniteNum(dna.positional) ||
    !isFiniteNum(dna.repertoireWidth) ||
    !isFiniteNum(dna.endgameStability)
  ) {
    return null;
  }

  const whiteStats = sanitizeColorStats(raw.whiteStats);
  const blackStats = sanitizeColorStats(raw.blackStats);
  const phaseStats = sanitizePhaseStats(raw.phaseStats);
  if (!whiteStats || !blackStats || !phaseStats) return null;

  if (!isPlainRecord(raw.rawMetrics)) return null;
  const rm = raw.rawMetrics;
  if (
    !isFiniteNum(rm.avgGamePlies) ||
    !isFiniteNum(rm.queenTradeRate) ||
    !isFiniteNum(rm.avgQueenTradePly) ||
    !isFiniteNum(rm.checkRatePer100) ||
    !isFiniteNum(rm.captureRatePer100) ||
    !isFiniteNum(rm.oppositeCastlingRate) ||
    !isFiniteNum(rm.kingAttackRate) ||
    !isFiniteNum(rm.sacrificeRatePer10Games)
  ) {
    return null;
  }

  const openingBookWhite = sanitizeOpeningBook(raw.openingBookWhite);
  const openingBookBlack = sanitizeOpeningBook(raw.openingBookBlack);
  const topOpeningsWhite = sanitizeOpeningLineSummaries(raw.topOpeningsWhite);
  const topOpeningsBlack = sanitizeOpeningLineSummaries(raw.topOpeningsBlack);
  const strengths = sanitizeTraitBullets(raw.strengths);
  const weaknesses = sanitizeTraitBullets(raw.weaknesses);
  const puzzles = sanitizeOpponentPuzzles(raw.puzzles);
  if (
    !openingBookWhite ||
    !openingBookBlack ||
    !topOpeningsWhite ||
    !topOpeningsBlack ||
    !strengths ||
    !weaknesses ||
    !puzzles
  ) {
    return null;
  }
  if (!Array.isArray(raw.gameplanTips) || !raw.gameplanTips.every((s) => typeof s === 'string')) {
    return null;
  }
  if (!Array.isArray(raw.gameIds) || !raw.gameIds.every((s) => typeof s === 'string')) {
    return null;
  }

  let externalSource: ExternalAccountBinding | undefined;
  if (isPlainRecord(raw.externalSource)) {
    const es = raw.externalSource;
    const plat = es.platform === 'chesscom' || es.platform === 'lichess' ? es.platform : null;
    const uname = typeof es.username === 'string' ? es.username.trim() : '';
    if (plat && uname && uname.length <= 64 && /^[A-Za-z0-9_-]+$/.test(uname)) {
      externalSource = {
        platform: plat,
        username: uname,
        perfType:
          typeof es.perfType === 'string' && es.perfType.trim()
            ? es.perfType.trim().slice(0, 64)
            : 'blitz,rapid,classical',
        maxGames: Math.round(clampNum(es.maxGames, 40, 1, 100)),
        lastSyncedAt: clampNum(es.lastSyncedAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
      };
    }
  }

  return {
    id: raw.id.trim(),
    name: raw.name.trim(),
    playerMatchName: isNonEmptyStr(raw.playerMatchName) ? raw.playerMatchName.trim() : raw.name.trim(),
    subtitle: typeof raw.subtitle === 'string' ? raw.subtitle : undefined,
    isLegend: typeof raw.isLegend === 'boolean' ? raw.isLegend : undefined,
    isSelf: typeof raw.isSelf === 'boolean' ? raw.isSelf : undefined,
    avatarBadge: typeof raw.avatarBadge === 'string' ? raw.avatarBadge : undefined,
    eraOrRating: typeof raw.eraOrRating === 'string' ? raw.eraOrRating : undefined,
    externalSource,
    sourceGamesCount: Math.max(0, Math.floor(clampNum(raw.sourceGamesCount, 0, 0, 100_000))),
    analyzedGamesCount: Math.max(0, Math.floor(clampNum(raw.analyzedGamesCount, 0, 0, 100_000))),
    estimatedElo: Math.round(clampNum(raw.estimatedElo, 1500, 600, 3200)),
    updatedAt: clampNum(raw.updatedAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
    styleArchetype: typeof raw.styleArchetype === 'string' ? raw.styleArchetype : 'Универсал',
    styleSummary: typeof raw.styleSummary === 'string' ? raw.styleSummary : '',
    styleDna: {
      aggression: clampNum(dna.aggression, 50, 0, 100),
      trades: clampNum(dna.trades, 50, 0, 100),
      tacticalRisk: clampNum(dna.tacticalRisk, 50, 0, 100),
      positional: clampNum(dna.positional, 50, 0, 100),
      repertoireWidth: clampNum(dna.repertoireWidth, 50, 0, 100),
      endgameStability: clampNum(dna.endgameStability, 50, 0, 100),
    },
    whiteStats,
    blackStats,
    phaseStats,
    openingBookWhite,
    openingBookBlack,
    topOpeningsWhite,
    topOpeningsBlack,
    strengths,
    weaknesses,
    gameplanTips: raw.gameplanTips as string[],
    puzzles,
    gameIds: raw.gameIds as string[],
    rawMetrics: {
      avgGamePlies: Math.max(0, rm.avgGamePlies),
      queenTradeRate: clampNum(rm.queenTradeRate, 0, 0, 1),
      avgQueenTradePly: Math.max(0, rm.avgQueenTradePly),
      checkRatePer100: Math.max(0, rm.checkRatePer100),
      captureRatePer100: Math.max(0, rm.captureRatePer100),
      oppositeCastlingRate: clampNum(rm.oppositeCastlingRate, 0, 0, 1),
      kingAttackRate: Math.max(0, rm.kingAttackRate),
      sacrificeRatePer10Games: Math.max(0, rm.sacrificeRatePer10Games),
    },
  };
}

function sanitizeSrsCard(raw: unknown): SrsCard | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (typeof raw.refId !== 'string' || !raw.refId.trim()) return null;
  if (raw.kind !== 'opening' && raw.kind !== 'tactic_mistake') return null;
  return {
    id: raw.id.trim(),
    kind: raw.kind,
    refId: raw.refId.trim(),
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : raw.refId,
    subtitle: typeof raw.subtitle === 'string' ? raw.subtitle : undefined,
    easeFactor: clampNum(raw.easeFactor, 2.5, 1.3, 3.5),
    intervalDays: clampNum(raw.intervalDays, 0, 0, 3650),
    repetitions: Math.floor(clampNum(raw.repetitions, 0, 0, 10000)),
    lapses: Math.floor(clampNum(raw.lapses, 0, 0, 10000)),
    nextReviewAt: clampNum(raw.nextReviewAt, Date.now(), 0, Number.MAX_SAFE_INTEGER),
    lastReviewedAt:
      typeof raw.lastReviewedAt === 'number' && Number.isFinite(raw.lastReviewedAt)
        ? raw.lastReviewedAt
        : undefined,
  };
}

/**
 * Builds a clean backup JSON object. Strictly allowlists domain data and NEVER reads
 * localStorage or includes BYOK LLM API keys.
 */
export function buildBackupPayload(data: {
  prefs: UserPreferences;
  games: GameRecord[];
  opponents: OpponentProfile[];
  trainingProfile: TrainingProfile;
  srsCards: SrsCard[];
  woodpeckerSets: WoodpeckerSet[];
}) {
  return {
    version: 3,
    exportedAt: new Date().toISOString(),
    prefs: data.prefs,
    games: data.games,
    opponents: data.opponents,
    trainingProfile: data.trainingProfile,
    srsCards: data.srsCards,
    woodpeckerSets: data.woodpeckerSets,
  };
}

/**
 * Strictly validates and sanitizes a parsed JSON backup payload before any DB writes.
 * Throws a descriptive Error if the payload structure is invalid or corrupted.
 */
export function validateBackupSnapshot(raw: unknown): ValidatedBackupSnapshot {
  if (!isPlainRecord(raw)) {
    throw new Error('Некорректный формат файла бэкапа: ожидается JSON-объект.');
  }
  if (!Array.isArray(raw.games)) {
    throw new Error('Некорректный формат файла бэкапа: отсутствует список партий (games).');
  }
  if (raw.games.length > MAX_BACKUP_GAMES) {
    throw new Error(`Слишком много партий в бэкапе (лимит ${MAX_BACKUP_GAMES}).`);
  }

  let skippedCount = 0;
  const seenGameIds = new Set<string>();
  const games: GameRecord[] = [];
  for (const item of raw.games) {
    const clean = sanitizeGameRecord(stripDangerousKeys(item));
    if (!clean || seenGameIds.has(clean.id)) {
      skippedCount++;
      continue;
    }
    seenGameIds.add(clean.id);
    games.push(clean);
  }

  if (raw.games.length > 0 && games.length === 0) {
    throw new Error('Все партии в файле бэкапа повреждены — восстановление отменено.');
  }

  const prefs = raw.prefs !== undefined ? sanitizePreferences(raw.prefs) : undefined;

  let opponents: OpponentProfile[] | undefined;
  if (raw.opponents !== undefined) {
    if (!Array.isArray(raw.opponents)) {
      throw new Error('Некорректный формат поля opponents в бэкапе.');
    }
    if (raw.opponents.length > MAX_BACKUP_OPPONENTS) {
      throw new Error(`Слишком много досье в бэкапе (лимит ${MAX_BACKUP_OPPONENTS}).`);
    }
    opponents = [];
    const seenOpp = new Set<string>();
    for (const item of raw.opponents) {
      const clean = sanitizeOpponentProfile(stripDangerousKeys(item));
      if (!clean || seenOpp.has(clean.id)) {
        skippedCount++;
        continue;
      }
      seenOpp.add(clean.id);
      opponents.push(clean);
    }
  }

  let trainingProfile: TrainingProfile | undefined;
  if (raw.trainingProfile !== undefined) {
    const tp = sanitizeTrainingProfile(raw.trainingProfile);
    trainingProfile = tp.profile;
    skippedCount += tp.droppedCount;
  }

  let srsCards: SrsCard[] | undefined;
  if (raw.srsCards !== undefined) {
    if (!Array.isArray(raw.srsCards)) {
      throw new Error('Некорректный формат поля srsCards в бэкапе.');
    }
    if (raw.srsCards.length > MAX_BACKUP_SRS) {
      throw new Error(`Слишком много карточек SRS в бэкапе (лимит ${MAX_BACKUP_SRS}).`);
    }
    srsCards = [];
    const seenSrs = new Set<string>();
    for (const item of raw.srsCards) {
      const card = sanitizeSrsCard(stripDangerousKeys(item));
      if (!card || seenSrs.has(card.id)) {
        skippedCount++;
        continue;
      }
      seenSrs.add(card.id);
      srsCards.push(card);
    }
  }

  let woodpeckerSets: WoodpeckerSet[] | undefined;
  if (raw.woodpeckerSets !== undefined) {
    if (!Array.isArray(raw.woodpeckerSets)) {
      throw new Error('Некорректный формат поля woodpeckerSets в бэкапе.');
    }
    if (raw.woodpeckerSets.length > MAX_BACKUP_WOODPECKER) {
      throw new Error(`Слишком много сетов Дятла в бэкапе (лимит ${MAX_BACKUP_WOODPECKER}).`);
    }
    woodpeckerSets = [];
    const seenWp = new Set<string>();
    for (const item of raw.woodpeckerSets) {
      if (!isPlainRecord(item)) {
        skippedCount++;
        continue;
      }
      const clean = sanitizeWoodpeckerSet(stripDangerousKeys(item) as unknown as WoodpeckerSet);
      if (clean.puzzleIds.length === 0 || seenWp.has(clean.id)) {
        skippedCount++;
        continue;
      }
      seenWp.add(clean.id);
      woodpeckerSets.push(clean);
    }
  }

  return {
    games,
    prefs,
    opponents,
    trainingProfile,
    srsCards,
    woodpeckerSets,
    skippedCount,
  };
}

/**
 * Atomically restores a validated backup snapshot in a single Dexie read-write transaction.
 * If any table write fails, IndexedDB rolls back every table automatically.
 */
export async function restoreBackupSnapshot(snapshot: ValidatedBackupSnapshot): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.games,
      db.preferences,
      db.opponents,
      db.trainingProfile,
      db.srsCards,
      db.woodpeckerSets,
    ],
    async () => {
      await db.games.clear();
      if (snapshot.games.length > 0) {
        await db.games.bulkPut(snapshot.games);
      }

      if (snapshot.prefs) {
        await db.preferences.put({ key: 'user', value: snapshot.prefs });
      }

      if (snapshot.opponents !== undefined) {
        await db.opponents.clear();
        if (snapshot.opponents.length > 0) {
          await db.opponents.bulkPut(snapshot.opponents);
        }
      }

      if (snapshot.trainingProfile) {
        await db.trainingProfile.put({
          ...snapshot.trainingProfile,
          key: 'default',
          updatedAt: Date.now(),
        });
      }

      if (snapshot.srsCards !== undefined) {
        await db.srsCards.clear();
        if (snapshot.srsCards.length > 0) {
          await db.srsCards.bulkPut(snapshot.srsCards);
        }
      }

      if (snapshot.woodpeckerSets !== undefined) {
        await db.woodpeckerSets.clear();
        if (snapshot.woodpeckerSets.length > 0) {
          await db.woodpeckerSets.bulkPut(snapshot.woodpeckerSets);
        }
      }
    }
  );
}


