import type { Color, PieceSymbol, Square } from './chess';

export interface StyleDna {
  aggression: number; // 0..100: king attacks, checks, flank pawn storms
  trades: number; // 0..100: capture/trade rate, early queen swaps, simplification
  tacticalRisk: number; // 0..100: sacrifices, opposite castling, sharp imbalances
  positional: number; // 0..100: center control, pawn integrity, prophylaxis, fianchetto
  repertoireWidth: number; // 0..100: opening diversity & depth
  endgameStability: number; // 0..100: endgame conversion & low blunder rate
}

export interface PhaseMetric {
  moveCount: number;
  avgCpLoss?: number;
  accuracy?: number;
  blunders: number;
  mistakes: number;
  inaccuracies: number;
}

export interface PhaseStats {
  opening: PhaseMetric;
  middlegame: PhaseMetric;
  endgame: PhaseMetric;
  hasEngineData: boolean;
}

export interface ColorRecordStats {
  games: number;
  wins: number;
  draws: number;
  losses: number;
  winRate: number; // 0..100 (draw = 0.5)
}

export interface BookMoveEntry {
  uci: string;
  san: string;
  count: number;
  wins: number;
  draws: number;
  losses: number;
  winRate: number; // 0..100 from the profiled player's perspective
  avgCpLoss?: number;
}

export interface OpeningLineSummary {
  id: string;
  ecoCode: string;
  name: string;
  ruName?: string;
  playerColor: Color;
  gamesCount: number;
  winRate: number;
  avgCpLoss?: number;
  isWeakness: boolean;
  isStrength: boolean;
  movesSan: string[];
  movesUci: string[];
  fenEnd: string;
  antiPlan: string;
}

export interface TraitBullet {
  title: string;
  detail: string;
  metric?: string;
  kind: 'strength' | 'weakness';
  sampleGameId?: string;
  samplePly?: number;
}

export interface OpponentPuzzle {
  id: string;
  kind: 'punish' | 'defend' | 'self_blunder';
  fen: string;
  sideToMove: Color;
  opponentMoveSan?: string;
  opponentMoveFrom?: Square;
  opponentMoveTo?: Square;
  bestMoveUci: string;
  bestMoveSan: string;
  pvSan: string[];
  cpSwing: number;
  gameTitle: string;
  moveNumber: number;
  hint: string;
  solved?: boolean;
}

export interface ExternalAccountBinding {
  platform: 'chesscom' | 'lichess';
  username: string;
  perfType: string;
  maxGames: number;
  lastSyncedAt: number;
}

export interface OpponentProfile {
  id: string;
  name: string;
  playerMatchName: string; // normalized matcher used to extract moves from PGNs
  subtitle?: string;
  isLegend?: boolean;
  isSelf?: boolean;
  avatarBadge?: string;
  eraOrRating?: string;
  externalSource?: ExternalAccountBinding;
  sourceGamesCount: number;
  analyzedGamesCount: number;
  estimatedElo: number;
  updatedAt: number;
  styleArchetype: string;
  styleSummary: string;
  styleDna: StyleDna;
  whiteStats: ColorRecordStats;
  blackStats: ColorRecordStats;
  phaseStats: PhaseStats;
  openingBookWhite: Record<string, BookMoveEntry[]>;
  openingBookBlack: Record<string, BookMoveEntry[]>;
  topOpeningsWhite: OpeningLineSummary[];
  topOpeningsBlack: OpeningLineSummary[];
  strengths: TraitBullet[];
  weaknesses: TraitBullet[];
  gameplanTips: string[];
  puzzles: OpponentPuzzle[];
  gameIds: string[];
  rawMetrics: {
    avgGamePlies: number;
    queenTradeRate: number; // 0..1
    avgQueenTradePly: number;
    checkRatePer100: number;
    captureRatePer100: number;
    oppositeCastlingRate: number;
    kingAttackRate: number;
    sacrificeRatePer10Games: number;
  };
}

export interface MimicryCandidate {
  uci: string;
  san: string;
  scoreCp?: number;
  scoreMate?: number;
  pvSan: string[];
}

export interface MimicryMoveDecision {
  uci: string;
  san: string;
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
  reasonKind: 'book' | 'style' | 'phase_error' | 'tactical' | 'standard_ai';
  reasonTitle: string;
  reasonDetail: string;
  coachTip: string;
  bookFrequencyPct?: number;
}
