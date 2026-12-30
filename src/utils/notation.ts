import type { Color, NotationMode } from '../types/chess';

const FIGURINE_WHITE: Record<string, string> = {
  K: '♔',
  Q: '♕',
  R: '♖',
  B: '♗',
  N: '♘',
};

const FIGURINE_BLACK: Record<string, string> = {
  K: '♚',
  Q: '♛',
  R: '♜',
  B: '♝',
  N: '♞',
};

const RU_PIECES: Record<string, string> = {
  K: 'Кр',
  Q: 'Ф',
  R: 'Л',
  B: 'С',
  N: 'К',
};

export function formatSan(san: string, mode: NotationMode, color: Color = 'w'): string {
  if (!san || mode === 'en') return san;
  if (/^[0O]-[0O](?:-[0O])?[+#]?$/.test(san)) {
    return san.replace(/0/g, 'O');
  }

  const map = mode === 'ru' ? RU_PIECES : color === 'w' ? FIGURINE_WHITE : FIGURINE_BLACK;

  // Replace leading piece letter and promotion piece (=Q, =N, etc.)
  let out = san;
  if (/^[KQRBN]/.test(out)) {
    out = (map[out[0]] ?? out[0]) + out.slice(1);
  }
  out = out.replace(/=([QRBN])/g, (_, p: string) => '=' + (map[p] ?? p));
  return out;
}

export function formatEval(evalCp?: number, evalMate?: number): string {
  if (evalMate !== undefined && Number.isFinite(evalMate)) {
    if (evalMate === 0) return '#';
    return evalMate > 0 ? `+M${Math.round(evalMate)}` : `-M${Math.round(Math.abs(evalMate))}`;
  }
  if (evalCp === undefined || !Number.isFinite(evalCp)) return '0.0';
  let rounded = Math.round(evalCp / 10) / 10;
  if (Object.is(rounded, -0)) rounded = 0;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(1)}`;
}

/**
 * Converts engine score (White perspective) to White's winning probability [0, 100]
 * using Lichess sigmoid curve (smooth and intuitive for Eval Bar and accuracy).
 */
export function evalToWinPercent(evalCp?: number, evalMate?: number): number {
  if (evalMate !== undefined && Number.isFinite(evalMate) && evalMate !== 0) {
    return evalMate > 0 ? 100 : 0;
  }
  if (evalCp === undefined || !Number.isFinite(evalCp)) return 50;
  const clamped = Math.max(-1500, Math.min(1500, evalCp));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * clamped)) - 1);
}

/**
 * Lichess-style per-move accuracy [0..100] based on win-percentage drop.
 */
export function winPercentDropToAccuracy(winBefore: number, winAfter: number): number {
  if (!Number.isFinite(winBefore) || !Number.isFinite(winAfter)) return 100;
  const drop = Math.max(0, winBefore - winAfter);
  const raw = 103.1668 * Math.exp(-0.04354 * drop) - 3.1669;
  return Math.max(0, Math.min(100, raw));
}

export const CLASSIFICATION_META: Record<
  string,
  { symbol: string; label: string; color: string; bg: string }
> = {
  brilliant: { symbol: '!!', label: 'Блестяще', color: '#22d3ee', bg: 'rgba(34,211,238,0.18)' },
  great: { symbol: '!', label: 'Сильный ход', color: '#60a5fa', bg: 'rgba(96,165,250,0.18)' },
  best: { symbol: '★', label: 'Лучший ход', color: '#36b984', bg: 'rgba(54,185,132,0.18)' },
  excellent: { symbol: '✓', label: 'Отличный', color: '#52c788', bg: 'rgba(82,199,136,0.15)' },
  good: { symbol: '·', label: 'Хороший', color: '#9ca3af', bg: 'rgba(156,163,175,0.14)' },
  book: { symbol: 'Т', label: 'Теория', color: '#d99b38', bg: 'rgba(217,155,56,0.18)' },
  inaccuracy: { symbol: '?!', label: 'Неточность', color: '#eab308', bg: 'rgba(234,179,8,0.2)' },
  mistake: { symbol: '?', label: 'Ошибка', color: '#f97316', bg: 'rgba(249,115,22,0.2)' },
  blunder: { symbol: '??', label: 'Зевок', color: '#ef4444', bg: 'rgba(239,68,68,0.22)' },
};
