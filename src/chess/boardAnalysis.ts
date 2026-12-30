import { Chess } from 'chess.js';
import type {
  Color,
  HangingPieceInfo,
  PieceSymbol,
  Square,
  SquareControlInfo,
} from '../types/chess';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;

export const PIECE_VALUE: Record<PieceSymbol, number> = {
  p: 1,
  n: 3,
  b: 3.1,
  r: 5,
  q: 9,
  k: 100,
};

export const PIECE_NAME_RU: Record<PieceSymbol, string> = {
  p: 'пешка',
  n: 'конь',
  b: 'слон',
  r: 'ладья',
  q: 'ферзь',
  k: 'король',
};

export const PIECE_NAME_RU_ACC: Record<PieceSymbol, string> = {
  p: 'пешку',
  n: 'коня',
  b: 'слона',
  r: 'ладью',
  q: 'ферзя',
  k: 'короля',
};

interface PieceOnBoard {
  square: Square;
  r: number;
  c: number;
  color: Color;
  type: PieceSymbol;
}

const KNIGHT_DIRS = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1],
];
const KING_DIRS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1],           [0, 1],
  [1, -1],  [1, 0],  [1, 1],
];
const DIAG_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ORTHO_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

function toSquare(r: number, c: number): Square {
  return `${FILES[c]}${RANKS[r]}` as Square;
}

function inBounds(r: number, c: number): boolean {
  return r >= 0 && r < 8 && c >= 0 && c < 8;
}

interface AttackGrid {
  grid: (PieceOnBoard | null)[][];
  pieces: PieceOnBoard[];
  attackedByW: PieceOnBoard[][][];
  attackedByB: PieceOnBoard[][][];
}

/**
 * Computes all pseudo-legal attack squares of every piece on the board,
 * including friendly pieces being defended (essential for hanging-piece & square-control overlays).
 */
function buildAttackGrid(fen: string): AttackGrid | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  const board = chess.board();
  const grid: (PieceOnBoard | null)[][] = Array.from({ length: 8 }, () => Array(8).fill(null));
  const pieces: PieceOnBoard[] = [];

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = board[r][c];
      if (cell) {
        const p: PieceOnBoard = {
          square: toSquare(r, c),
          r,
          c,
          color: cell.color as Color,
          type: cell.type as PieceSymbol,
        };
        grid[r][c] = p;
        pieces.push(p);
      }
    }
  }

  const attackedByW: PieceOnBoard[][][] = Array.from({ length: 8 }, () =>
    Array.from({ length: 8 }, () => [])
  );
  const attackedByB: PieceOnBoard[][][] = Array.from({ length: 8 }, () =>
    Array.from({ length: 8 }, () => [])
  );

  for (const p of pieces) {
    const target = p.color === 'w' ? attackedByW : attackedByB;
    const add = (nr: number, nc: number) => {
      if (inBounds(nr, nc)) target[nr][nc].push(p);
    };

    if (p.type === 'p') {
      const dir = p.color === 'w' ? -1 : 1;
      add(p.r + dir, p.c - 1);
      add(p.r + dir, p.c + 1);
    } else if (p.type === 'n') {
      for (const [dr, dc] of KNIGHT_DIRS) add(p.r + dr, p.c + dc);
    } else if (p.type === 'k') {
      for (const [dr, dc] of KING_DIRS) add(p.r + dr, p.c + dc);
    } else {
      const dirs =
        p.type === 'b' ? DIAG_DIRS : p.type === 'r' ? ORTHO_DIRS : [...DIAG_DIRS, ...ORTHO_DIRS];
      for (const [dr, dc] of dirs) {
        let nr = p.r + dr;
        let nc = p.c + dc;
        while (inBounds(nr, nc)) {
          add(nr, nc);
          if (grid[nr][nc]) break; // stop ray at first blocking piece
          nr += dr;
          nc += dc;
        }
      }
    }
  }

  return { grid, pieces, attackedByW, attackedByB };
}

function findHangingFromGrid(data: AttackGrid): HangingPieceInfo[] {
  const { pieces, attackedByW, attackedByB } = data;
  const hanging: HangingPieceInfo[] = [];

  for (const p of pieces) {
    if (p.type === 'k') continue;
    const rawEnemies = p.color === 'w' ? attackedByB[p.r][p.c] : attackedByW[p.r][p.c];
    const friends = p.color === 'w' ? attackedByW[p.r][p.c] : attackedByB[p.r][p.c];

    // Enemy king cannot legally capture a defended piece
    const enemies =
      friends.length > 0 ? rawEnemies.filter((e) => e.type !== 'k') : rawEnemies;

    if (enemies.length === 0) continue;

    const myVal = PIECE_VALUE[p.type];
    const minEnemyVal = Math.min(...enemies.map((e) => PIECE_VALUE[e.type]));

    if (friends.length === 0) {
      hanging.push({
        square: p.square,
        color: p.color,
        type: p.type,
        attackers: enemies.length,
        defenders: 0,
        severity: 'undefended',
      });
    } else if (myVal - minEnemyVal >= 0.5) {
      // Strictly lower-value attacker (avoids flagging equal Knight 3.0 vs defended Bishop 3.1)
      hanging.push({
        square: p.square,
        color: p.color,
        type: p.type,
        attackers: enemies.length,
        defenders: friends.length,
        severity: 'en-prise',
      });
    } else if (enemies.length > friends.length && minEnemyVal <= myVal + 0.2) {
      hanging.push({
        square: p.square,
        color: p.color,
        type: p.type,
        attackers: enemies.length,
        defenders: friends.length,
        severity: 'outnumbered',
      });
    }
  }

  return hanging;
}

export function computeSquareControl(fen: string): Record<Square, SquareControlInfo> {
  const data = buildAttackGrid(fen);
  const result = {} as Record<Square, SquareControlInfo>;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sq = toSquare(r, c);
      const w = data ? data.attackedByW[r][c].length : 0;
      const b = data ? data.attackedByB[r][c].length : 0;
      result[sq] = { square: sq, whiteAttackers: w, blackAttackers: b, net: w - b };
    }
  }
  return result;
}

export function findHangingPieces(fen: string): HangingPieceInfo[] {
  const data = buildAttackGrid(fen);
  return data ? findHangingFromGrid(data) : [];
}

export function computeMaterialBalance(fen: string): {
  white: number;
  black: number;
  diff: number; // positive = white up
  capturedByWhite: PieceSymbol[];
  capturedByBlack: PieceSymbol[];
} {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return { white: 0, black: 0, diff: 0, capturedByWhite: [], capturedByBlack: [] };
  }
  const startCounts: Record<PieceSymbol, number> = { p: 8, n: 2, b: 2, r: 2, q: 1, k: 1 };
  const curW: Record<PieceSymbol, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };
  const curB: Record<PieceSymbol, number> = { p: 0, n: 0, b: 0, r: 0, q: 0, k: 0 };

  let white = 0;
  let black = 0;
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      const t = cell.type as PieceSymbol;
      if (cell.color === 'w') {
        curW[t]++;
        if (t !== 'k') white += Math.round(PIECE_VALUE[t]);
      } else {
        curB[t]++;
        if (t !== 'k') black += Math.round(PIECE_VALUE[t]);
      }
    }
  }

  const order: PieceSymbol[] = ['q', 'r', 'b', 'n', 'p'];
  const capturedByWhite: PieceSymbol[] = [];
  const capturedByBlack: PieceSymbol[] = [];
  for (const p of order) {
    const missingB = Math.max(0, startCounts[p] - curB[p]);
    const missingW = Math.max(0, startCounts[p] - curW[p]);
    for (let i = 0; i < missingB; i++) capturedByWhite.push(p);
    for (let i = 0; i < missingW; i++) capturedByBlack.push(p);
  }

  return { white, black, diff: white - black, capturedByWhite, capturedByBlack };
}

export function detectMoveMotifs(
  fenBefore: string,
  moveUci: string,
  fenAfter: string
): string[] {
  const motifs: string[] = [];
  if (moveUci.length < 4) return motifs;
  const from = moveUci.slice(0, 2) as Square;
  const to = moveUci.slice(2, 4) as Square;
  const promotion = moveUci.length > 4 ? (moveUci[4] as PieceSymbol) : undefined;

  let before: Chess;
  let after: Chess;
  try {
    before = new Chess(fenBefore);
    after = new Chess(fenAfter);
  } catch {
    return motifs;
  }

  const moverColor = before.turn() as Color;
  const enemyColor: Color = moverColor === 'w' ? 'b' : 'w';

  const movingPiece = before.get(from);
  const directCapture = before.get(to);
  const isEnPassant = Boolean(
    movingPiece?.type === 'p' && !directCapture && from[0] !== to[0]
  );

  if (after.isCheckmate()) {
    motifs.push('Мат');
    return motifs;
  }

  // Compute post-move attack grid once and reuse for checks, forks, and hanging pieces
  const afterGrid = buildAttackGrid(fenAfter);

  if (after.inCheck() && afterGrid) {
    const { attackedByW, attackedByB, pieces } = afterGrid;
    const enemyKing = pieces.find((p) => p.type === 'k' && p.color === enemyColor);
    if (enemyKing) {
      const checkers = (moverColor === 'w' ? attackedByW : attackedByB)[enemyKing.r][enemyKing.c];
      if (checkers.length >= 2) {
        motifs.push('Двойной шах');
      } else if (checkers.length === 1 && checkers[0].square !== to) {
        motifs.push('Вскрытый шах');
      } else {
        motifs.push('Шах');
      }
    }
  }

  if (movingPiece?.type === 'k' && Math.abs(from.charCodeAt(0) - to.charCodeAt(0)) === 2) {
    motifs.push('Рокировка');
  }

  if (promotion) {
    motifs.push('Превращение пешки');
  }

  if (isEnPassant) {
    motifs.push('Взятие на проходе');
  }

  // Check if the moved piece now forks 2+ valuable enemy pieces (including king or undefended pieces)
  if (afterGrid) {
    const { pieces, attackedByW, attackedByB } = afterGrid;
    const movedNow = pieces.find((p) => p.square === to && p.color === moverColor);
    if (movedNow) {
      const enemyTargets: PieceOnBoard[] = [];
      for (const target of pieces) {
        if (target.color !== enemyColor) continue;
        const myAttacks = (moverColor === 'w' ? attackedByW : attackedByB)[target.r][target.c];
        if (myAttacks.some((a) => a.square === to)) {
          const enemyDefs = (enemyColor === 'w' ? attackedByW : attackedByB)[target.r][target.c];
          const valuable =
            target.type === 'k' ||
            PIECE_VALUE[target.type] > PIECE_VALUE[movedNow.type] ||
            (target.type !== 'p' && enemyDefs.length === 0);
          if (valuable) enemyTargets.push(target);
        }
      }
      if (enemyTargets.length >= 2) {
        motifs.push('Вилка / двойной удар');
      }
    }
  }

  if (directCapture) {
    const hangingBefore = findHangingPieces(fenBefore);
    if (hangingBefore.some((h) => h.square === to && h.severity === 'undefended')) {
      motifs.push('Взятие незащищённой фигуры');
    } else if (
      movingPiece &&
      PIECE_VALUE[directCapture.type as PieceSymbol] > PIECE_VALUE[movingPiece.type as PieceSymbol]
    ) {
      motifs.push('Выигрыш материала');
    }
  }

  // Check if mover left own valuable piece hanging after this move
  if (afterGrid) {
    const hangingAfter = findHangingFromGrid(afterGrid).filter((h) => h.color === moverColor);
    if (hangingAfter.some((h) => h.type !== 'p' && h.severity === 'undefended')) {
      motifs.push('Фигура оставлена под боем');
    }
  }

  return motifs;
}
