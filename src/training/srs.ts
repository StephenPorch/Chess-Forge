import type { SrsCard } from '../types/training';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_INTERVAL_DAYS = 3650; // 10 years upper bound to avoid Date overflow
const MIN_EASE = 1.3;
const MAX_EASE = 3.5;

function finiteOr(val: number | undefined, fallback: number): number {
  return val !== undefined && Number.isFinite(val) ? val : fallback;
}

export function createSrsCard(params: {
  id: string;
  kind: SrsCard['kind'];
  refId: string;
  title: string;
  subtitle?: string;
  now?: number;
}): SrsCard {
  const now = finiteOr(params.now, Date.now());
  return {
    id: params.id,
    kind: params.kind,
    refId: params.refId,
    title: params.title,
    subtitle: params.subtitle,
    easeFactor: 2.5,
    intervalDays: 0,
    repetitions: 0,
    lapses: 0,
    nextReviewAt: now,
  };
}

/**
 * SM-2 Spaced Repetition review update.
 * quality:
 *  - 0..2: failed / forgot -> reset repetitions, interval = 0.5 day (12h)
 *  - 3: hard (correct with hints/hesitation)
 *  - 4: good (clean recall)
 *  - 5: easy (instant recall)
 */
export function reviewSrsCard(card: SrsCard, quality: 0 | 1 | 2 | 3 | 4 | 5, now = Date.now()): SrsCard {
  const safeNow = finiteOr(now, Date.now());
  const q = Math.max(0, Math.min(5, Math.round(finiteOr(quality, 0))));
  const baseEase = Math.max(MIN_EASE, Math.min(MAX_EASE, finiteOr(card.easeFactor, 2.5)));
  const baseInterval = Math.max(0, Math.min(MAX_INTERVAL_DAYS, finiteOr(card.intervalDays, 0)));
  const baseReps = Math.max(0, Math.floor(finiteOr(card.repetitions, 0)));
  const baseLapses = Math.max(0, Math.floor(finiteOr(card.lapses, 0)));

  let ease = baseEase + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  if (ease < MIN_EASE) ease = MIN_EASE;
  if (ease > MAX_EASE) ease = MAX_EASE;
  ease = Math.round(ease * 100) / 100;

  let repetitions = baseReps;
  let intervalDays = baseInterval;
  let lapses = baseLapses;

  if (q < 3) {
    repetitions = 0;
    lapses += 1;
    intervalDays = 0.5; // revisit in 12 hours (or right away in review queue)
  } else {
    repetitions += 1;
    if (repetitions === 1) {
      intervalDays = q === 5 ? 3 : 1;
    } else if (repetitions === 2) {
      intervalDays = q === 5 ? 7 : q === 3 ? 4 : 6;
    } else {
      const mult = q === 3 ? 0.85 : q === 5 ? 1.25 : 1.0;
      const effectivePrev = Math.max(1, baseInterval);
      intervalDays = Math.max(1, Math.min(MAX_INTERVAL_DAYS, Math.round(effectivePrev * ease * mult)));
    }
  }

  return {
    ...card,
    easeFactor: ease,
    intervalDays,
    repetitions,
    lapses,
    lastReviewedAt: safeNow,
    nextReviewAt: safeNow + Math.round(intervalDays * DAY_MS),
  };
}

export function isCardDue(card: SrsCard, now = Date.now()): boolean {
  const safeNow = finiteOr(now, Date.now());
  if (!Number.isFinite(card.nextReviewAt)) return true;
  return card.nextReviewAt <= safeNow;
}

export function getDueCards(cards: SrsCard[], kind?: SrsCard['kind'], now = Date.now()): SrsCard[] {
  const safeNow = finiteOr(now, Date.now());
  return cards
    .filter((c) => (!kind || c.kind === kind) && isCardDue(c, safeNow))
    .sort((a, b) => finiteOr(a.nextReviewAt, 0) - finiteOr(b.nextReviewAt, 0));
}

export function formatIntervalRu(days: number): string {
  if (!Number.isFinite(days) || days <= 0) return 'Сейчас';
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} ч`;
  const d = Math.round(days);
  if (d === 1) return '1 день';
  if (d < 5) return `${d} дня`;
  if (d < 30) return `${d} дн.`;
  const months = Math.max(1, Math.round(d / 30));
  return `${months} мес.`;
}
