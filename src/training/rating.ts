import type { TacticPuzzle } from '../types/training';

export interface RatingUpdate {
  newRating: number;
  newRd: number;
  delta: number;
}

const MIN_RATING = 600;
const MAX_RATING = 2600;

function sanitizeFinite(val: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

/**
 * Responsive Elo / Glicko-inspired puzzle rating update.
 * Uses RD (rating deviation) as dynamic K-factor so new players calibrate quickly
 * and established players move smoothly.
 */
export function updatePuzzleRating(
  playerRating: number,
  playerRd: number,
  puzzleRating: number,
  solved: boolean
): RatingUpdate {
  const safeRating = Math.round(sanitizeFinite(playerRating, 1350, MIN_RATING, MAX_RATING));
  const safeRd = sanitizeFinite(playerRd, 140, 55, 350);
  const safePuzzle = sanitizeFinite(puzzleRating, 1350, 400, 3200);

  const expected = 1 / (1 + Math.pow(10, (safePuzzle - safeRating) / 400));
  const actual = solved ? 1 : 0;
  const k = Math.max(16, Math.min(48, Math.round(safeRd * 0.28)));
  const rawDelta = Math.round(k * (actual - expected));
  // Ensure visible non-zero feedback on normal rating gaps
  const intendedDelta = rawDelta === 0 ? (solved ? 1 : -1) : rawDelta;
  const newRating = Math.max(MIN_RATING, Math.min(MAX_RATING, safeRating + intendedDelta));
  const newRd = Math.max(55, Math.min(350, Math.round(safeRd * 0.96)));
  return { newRating, newRd, delta: newRating - safeRating };
}

/**
 * Selects the next adaptive puzzle close to `targetRating` (within expanding band),
 * excluding already solved IDs and optionally filtering by tactical theme.
 */
export function pickAdaptivePuzzle(
  pool: TacticPuzzle[],
  opts: {
    targetRating: number;
    solvedIds: Set<string>;
    theme?: string;
    excludeId?: string;
  }
): TacticPuzzle | null {
  const safeTarget = sanitizeFinite(opts.targetRating, 1350, MIN_RATING, MAX_RATING);
  const themeMatches = pool.filter((p) => {
    if (!p || !Array.isArray(p.moves) || p.moves.length === 0) return false;
    if (opts.theme && opts.theme !== 'all') {
      if (!Array.isArray(p.themes) || !p.themes.includes(opts.theme)) return false;
    }
    return true;
  });
  if (themeMatches.length === 0) return null;

  const withoutExcluded = opts.excludeId
    ? themeMatches.filter((p) => p.id !== opts.excludeId)
    : themeMatches;
  const filtered = withoutExcluded.length > 0 ? withoutExcluded : themeMatches;

  const unsolved = filtered.filter((p) => !opts.solvedIds.has(p.id));
  const candidates = unsolved.length > 0 ? unsolved : filtered;

  // Try tight rating bands first: ±80, ±160, ±300, then anything
  for (const band of [80, 160, 300, 2000]) {
    const inBand = candidates.filter((p) => {
      const r = Number.isFinite(p.rating) ? p.rating : 1350;
      return Math.abs(r - safeTarget) <= band;
    });
    if (inBand.length > 0) {
      return inBand[Math.floor(Math.random() * inBand.length)];
    }
  }
  return candidates[0];
}
