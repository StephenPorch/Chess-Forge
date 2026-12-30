import type { WoodpeckerCycle, WoodpeckerSet } from '../types/training';

const MAX_ATTEMPT_SEC = 3600; // cap idle tab pauses at 1h per puzzle

function deduplicateIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string') continue;
    const trimmed = id.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function safeInt(val: number | undefined, fallback = 0, min = 0): number {
  if (val === undefined || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.floor(val));
}

export function createWoodpeckerSet(params: {
  name: string;
  puzzleIds: string[];
  sourceKind: WoodpeckerSet['sourceKind'];
  now?: number;
}): WoodpeckerSet {
  const now = params.now !== undefined && Number.isFinite(params.now) ? params.now : Date.now();
  const uniqueIds = deduplicateIds(params.puzzleIds);
  return {
    id: `wp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: params.name.trim() || `Сет Дятла (${uniqueIds.length})`,
    createdAt: now,
    puzzleIds: uniqueIds,
    sourceKind: params.sourceKind,
    currentCycleIndex: 0,
    currentPuzzleIndex: 0,
    cycles: [
      {
        cycleNum: 1,
        startedAt: now,
        solvedCount: 0,
        failedCount: 0,
        totalCount: uniqueIds.length,
        durationSec: 0,
      },
    ],
  };
}

/**
 * Restores internal invariants of a WoodpeckerSet (e.g. after JSON backup import
 * or if custom puzzles were pruned).
 */
export function sanitizeWoodpeckerSet(
  raw: WoodpeckerSet,
  validPuzzleIds?: Set<string>
): WoodpeckerSet {
  let puzzleIds = deduplicateIds(Array.isArray(raw.puzzleIds) ? raw.puzzleIds : []);
  if (validPuzzleIds) {
    puzzleIds = puzzleIds.filter((id) => validPuzzleIds.has(id));
  }

  const createdAt = Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now();
  const rawCycles = Array.isArray(raw.cycles) && raw.cycles.length > 0 ? raw.cycles : [];
  const cycles: WoodpeckerCycle[] =
    rawCycles.length > 0
      ? rawCycles.map((c, idx) => {
          const solvedCount = Math.min(puzzleIds.length, safeInt(c?.solvedCount, 0));
          const failedCount = Math.min(
            Math.max(0, puzzleIds.length - solvedCount),
            safeInt(c?.failedCount, 0)
          );
          return {
            cycleNum: safeInt(c?.cycleNum, idx + 1, 1),
            startedAt: Number.isFinite(c?.startedAt) ? c.startedAt : createdAt,
            completedAt:
              c?.completedAt !== undefined && Number.isFinite(c.completedAt)
                ? c.completedAt
                : undefined,
            solvedCount,
            failedCount,
            totalCount: puzzleIds.length,
            durationSec: safeInt(c?.durationSec, 0),
          };
        })
      : [
          {
            cycleNum: 1,
            startedAt: createdAt,
            solvedCount: 0,
            failedCount: 0,
            totalCount: puzzleIds.length,
            durationSec: 0,
          },
        ];

  const currentCycleIndex = Math.min(
    cycles.length - 1,
    safeInt(raw.currentCycleIndex, cycles.length - 1)
  );
  const activeCycle = cycles[currentCycleIndex];
  const recordedDone = activeCycle.solvedCount + activeCycle.failedCount;
  const currentPuzzleIndex = Math.min(
    puzzleIds.length,
    Math.max(recordedDone, safeInt(raw.currentPuzzleIndex, recordedDone))
  );
  if (currentPuzzleIndex >= puzzleIds.length && puzzleIds.length > 0 && !activeCycle.completedAt) {
    activeCycle.completedAt = Date.now();
  }

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `wp_${createdAt.toString(36)}`,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Сет Дятла',
    createdAt,
    puzzleIds,
    sourceKind:
      raw.sourceKind === 'pgn_blunder' || raw.sourceKind === 'mixed' ? raw.sourceKind : 'builtin',
    cycles,
    currentCycleIndex,
    currentPuzzleIndex,
  };
}

export function recordWoodpeckerAttempt(
  set: WoodpeckerSet,
  solved: boolean,
  elapsedSec: number,
  now = Date.now()
): WoodpeckerSet {
  if (set.puzzleIds.length === 0) return set;
  const cycles = set.cycles.map((c) => ({ ...c }));
  const cur = cycles[set.currentCycleIndex];
  if (!cur) return set;

  // Prevent double-recording attempts after the cycle is already completed
  if (set.currentPuzzleIndex >= set.puzzleIds.length || cur.completedAt !== undefined) {
    return set;
  }

  const safeElapsed = Number.isFinite(elapsedSec)
    ? Math.max(1, Math.min(MAX_ATTEMPT_SEC, Math.round(elapsedSec)))
    : 1;
  const safeNow = Number.isFinite(now) ? now : Date.now();

  if (solved) cur.solvedCount += 1;
  else cur.failedCount += 1;
  cur.durationSec = safeInt(cur.durationSec, 0) + safeElapsed;

  const nextIdx = set.currentPuzzleIndex + 1;
  const finishedCycle = nextIdx >= set.puzzleIds.length;
  if (finishedCycle) {
    cur.completedAt = safeNow;
  }

  return {
    ...set,
    cycles,
    currentPuzzleIndex: finishedCycle ? set.puzzleIds.length : nextIdx,
  };
}

export function startNextWoodpeckerCycle(set: WoodpeckerSet, now = Date.now()): WoodpeckerSet {
  if (set.puzzleIds.length === 0) return set;
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const baseCycles = Array.isArray(set.cycles) ? set.cycles : [];
  const nextNum = baseCycles.length + 1;
  return {
    ...set,
    cycles: [
      ...baseCycles,
      {
        cycleNum: nextNum,
        startedAt: safeNow,
        solvedCount: 0,
        failedCount: 0,
        totalCount: set.puzzleIds.length,
        durationSec: 0,
      },
    ],
    currentCycleIndex: baseCycles.length,
    currentPuzzleIndex: 0,
  };
}

export function formatDurationRu(sec: number): string {
  if (!Number.isFinite(sec)) return '0 с';
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m === 0) return `${rem} с`;
  return `${m} м ${rem < 10 ? '0' : ''}${rem} с`;
}
