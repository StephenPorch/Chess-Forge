export type Color = 'w' | 'b';
export type PieceSymbol = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
export type Square =
  | 'a8' | 'b8' | 'c8' | 'd8' | 'e8' | 'f8' | 'g8' | 'h8'
  | 'a7' | 'b7' | 'c7' | 'd7' | 'e7' | 'f7' | 'g7' | 'h7'
  | 'a6' | 'b6' | 'c6' | 'd6' | 'e6' | 'f6' | 'g6' | 'h6'
  | 'a5' | 'b5' | 'c5' | 'd5' | 'e5' | 'f5' | 'g5' | 'h5'
  | 'a4' | 'b4' | 'c4' | 'd4' | 'e4' | 'f4' | 'g4' | 'h4'
  | 'a3' | 'b3' | 'c3' | 'd3' | 'e3' | 'f3' | 'g3' | 'h3'
  | 'a2' | 'b2' | 'c2' | 'd2' | 'e2' | 'f2' | 'g2' | 'h2'
  | 'a1' | 'b1' | 'c1' | 'd1' | 'e1' | 'f1' | 'g1' | 'h1';

export type NotationMode = 'figurine' | 'ru' | 'en';
export type BoardThemeId = 'walnut' | 'slate' | 'emerald';
export type ThemePreference = 'dark' | 'light' | 'system';
export type UiPaletteId = 'obsidian' | 'arena' | 'pulse';

export type NavSection =
  | 'dashboard'
  | 'analyze'
  | 'scouting'
  | 'play'
  | 'tactics'
  | 'openings'
  | 'studies'
  | 'lessons'
  | 'editor'
  | 'settings';

export type ArrowKind = 'best' | 'threat' | 'plan' | 'opponent' | 'user';

export interface BoardArrow {
  from: Square;
  to: Square;
  kind: ArrowKind;
  color?: string;
  label?: string;
}

export interface BoardCircle {
  square: Square;
  color: string;
}

export type MoveClassification =
  | 'brilliant'
  | 'great'
  | 'best'
  | 'excellent'
  | 'good'
  | 'book'
  | 'inaccuracy'
  | 'mistake'
  | 'blunder';

export interface MoveNode {
  id: string;
  ply: number; // 0 for root
  moveNumber: number;
  color: Color; // side that made the move (root uses side-to-move)
  san: string; // '' for root
  uci: string; // '' for root
  from?: Square;
  to?: Square;
  promotion?: PieceSymbol;
  fen: string;
  fenBefore: string;
  comment?: string;
  nags: number[];
  arrows: BoardArrow[];
  circles: BoardCircle[];
  parentId: string | null;
  children: string[];
  // Engine analysis fields (populated after analysis)
  evalCp?: number; // from White's perspective in centipawns
  evalMate?: number; // from White's perspective (+N white mates in N, -N black mates in N)
  bestMoveUci?: string;
  bestMoveSan?: string;
  bestLineSan?: string[];
  cpLoss?: number;
  classification?: MoveClassification;
  explanation?: string;
  motifs?: string[];
}

export interface EcoMatch {
  code: string;
  name: string;
  ruName?: string;
  epd?: string;
  pgn?: string;
  ply: number;
}

export interface GameRecord {
  id: string;
  title: string;
  white: string;
  black: string;
  whiteElo?: number;
  blackElo?: number;
  result: string;
  date: string;
  event: string;
  site?: string;
  headers: Record<string, string>;
  initialFen: string;
  rootId: string;
  nodes: Record<string, MoveNode>;
  mainlineIds: string[]; // includes rootId at index 0
  eco?: EcoMatch;
  source: 'pgn' | 'lichess' | 'chesscom' | 'editor' | 'legend';
  importedAt: number;
  analyzed?: boolean;
  whiteAccuracy?: number;
  blackAccuracy?: number;
  rawPgn: string;
  tags?: string[];
}

export interface EngineLine {
  multipv: number;
  depth: number;
  scoreCp?: number; // always normalized to White's perspective
  scoreMate?: number; // always normalized to White's perspective
  pvUci: string[];
  pvSan: string[];
}

export interface OverlaySettings {
  showEvalBar: boolean;
  showBestArrow: boolean;
  showThreatArrow: boolean;
  showHangingPieces: boolean;
  showControlHeatmap: boolean;
  showMoveBadges: boolean;
  showCoordinates: boolean;
  soundEnabled: boolean;
}

export interface SquareControlInfo {
  square: Square;
  whiteAttackers: number;
  blackAttackers: number;
  net: number; // whiteAttackers - blackAttackers
}

export interface HangingPieceInfo {
  square: Square;
  color: Color;
  type: PieceSymbol;
  attackers: number;
  defenders: number;
  severity: 'undefended' | 'outnumbered' | 'en-prise';
}

export interface UserPreferences {
  theme: ThemePreference;
  uiPalette?: UiPaletteId;
  boardTheme: BoardThemeId;
  notation: NotationMode;
  targetElo: number;
  overlays: OverlaySettings;
  engineDepth: number;
  engineMultiPv: number;
}
