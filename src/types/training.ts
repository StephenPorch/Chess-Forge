import type { BoardArrow, BoardCircle, Color } from './chess';

export const TACTIC_THEME_RU: Record<string, string> = {
  fork: 'Вилка',
  pin: 'Связка',
  skewer: 'Рентген',
  discoveredAttack: 'Вскрытое нападение',
  doubleCheck: 'Двойной шах',
  deflection: 'Отвлечение',
  attraction: 'Завлечение',
  clearance: 'Освобождение поля/линии',
  interference: 'Перекрытие',
  backRankMate: 'Слабость 8-й горизонтали',
  smotheredMate: 'Спёртый мат',
  mateIn1: 'Мат в 1 ход',
  mateIn2: 'Мат в 2 хода',
  mateIn3: 'Мат в 3 хода',
  sacrifice: 'Жертва',
  hangingPiece: 'Висячая фигура',
  trappedPiece: 'Ловля фигуры',
  xRayAttack: 'Сквозной удар',
  endgame: 'Эндшпильная тактика',
  promotion: 'Превращение пешки',
  underPromotion: 'Слабое превращение',
  quietMove: 'Тихий ход',
  zugzwang: 'Цугцванг',
  exposedKing: 'Раскрытый король',
  kingsideAttack: 'Атака на короля',
  pgnBlunder: 'Мой зевок из PGN',
};

export interface TacticPuzzle {
  id: string;
  fen: string;
  /**
   * UCI move sequence.
   * When `hasSetupMove` is true (Lichess format), moves[0] is opponent's setup move played automatically,
   * and the player solves moves[1], moves[3], ...
   * When `hasSetupMove` is false (e.g. converted from user PGN blunder), player solves moves[0] directly.
   */
  moves: string[];
  hasSetupMove: boolean;
  rating: number;
  themes: string[];
  source: 'lichess' | 'pgn_blunder';
  label?: string;
}

export type StudyCategory = 'pawn' | 'rook' | 'minor' | 'classic' | 'draw';

export interface StudyItem {
  id: string;
  title: string;
  author: string;
  category: StudyCategory;
  goal: 'win' | 'draw';
  difficulty: 1 | 2 | 3 | 4;
  fen: string;
  sideToMove: Color;
  /** Full forced move sequence starting with solver's move (alternating solver / opponent replies) */
  solutionUci: string[];
  hint1: string;
  hint2: string;
  ideaExplanation: string;
  tags: string[];
}

export interface OpeningBranch {
  id: string;
  name: string;
  movesSan: string[];
  movesUci: string[];
  fenEnd: string;
  plan: string;
  trapNote?: string;
  annotations?: Record<number, string>; // 0-based ply index -> note
}

export interface OpeningRepertoire {
  id: string;
  ecoCode: string;
  name: string;
  side: Color;
  level: 'base' | 'intermediate' | 'advanced';
  summary: string;
  keyPlans: string[];
  branches: OpeningBranch[];
  isCustom?: boolean;
}

export type LessonTrack = 'basics' | 'tactics' | 'strategy' | 'endgame';

export interface LessonStepQuiz {
  prompt: string;
  expectedUci: string[]; // 1+ accepted winning UCI moves
  expectedSan: string;
  hint: string;
  successText: string;
}

export interface LessonStep {
  id: string;
  title: string;
  text: string;
  fen: string;
  orientation?: Color;
  arrows?: BoardArrow[];
  circles?: BoardCircle[];
  quiz?: LessonStepQuiz;
}

export interface LessonItem {
  id: string;
  track: LessonTrack;
  order: number;
  title: string;
  subtitle: string;
  durationMin: number;
  levelElo: string;
  steps: LessonStep[];
}

export interface SrsCard {
  id: string;
  kind: 'opening' | 'tactic_mistake';
  refId: string; // e.g. `${openingId}::${branchId}` or puzzleId
  title: string;
  subtitle?: string;
  easeFactor: number; // default 2.5, min 1.3
  intervalDays: number; // 0 for new
  repetitions: number;
  lapses: number;
  nextReviewAt: number; // epoch ms
  lastReviewedAt?: number;
}

export interface WoodpeckerCycle {
  cycleNum: number;
  startedAt: number;
  completedAt?: number;
  solvedCount: number;
  failedCount: number;
  totalCount: number;
  durationSec: number;
}

export interface WoodpeckerSet {
  id: string;
  name: string;
  createdAt: number;
  puzzleIds: string[];
  sourceKind: 'builtin' | 'pgn_blunder' | 'mixed';
  cycles: WoodpeckerCycle[];
  currentCycleIndex: number;
  currentPuzzleIndex: number;
}

export interface DailyActivityEntry {
  tactics: number;
  openings: number;
  studies: number;
  lessons: number;
  analyzed: number;
  xp: number;
}

export interface TrainingProfile {
  key: string; // 'default'
  puzzleRating: number;
  puzzleRd: number;
  solvedCount: number;
  failedCount: number;
  streak: number;
  bestStreak: number;
  solvedPuzzleIds: string[];
  completedLessonIds: string[];
  completedStudyIds: string[];
  customPuzzles: TacticPuzzle[];
  customOpenings: OpeningRepertoire[];
  dailyActivity?: Record<string, DailyActivityEntry>;
  updatedAt: number;
}
