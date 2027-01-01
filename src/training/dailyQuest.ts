import type { GameRecord, NavSection } from '../types/chess';
import type { DailyActivityEntry, SrsCard, TrainingProfile, WoodpeckerSet } from '../types/training';
import { getDueCards } from './srs';
import { formatDurationRu } from './woodpecker';

export const DAILY_XP_GOAL = 200;

export type DailyActivityKind = 'tactics' | 'openings' | 'studies' | 'lessons' | 'analyzed';

export const XP_REWARDS: Record<DailyActivityKind, number> = {
  tactics: 12, // 5 puzzles = 60 XP
  openings: 50, // 1 branch / SRS review = 50 XP
  studies: 50, // 1 study = 50 XP
  lessons: 50, // 1 lesson = 50 XP
  analyzed: 40, // 1 full game analysis or sparring game = 40 XP
};

export const EMPTY_DAILY_ACTIVITY: DailyActivityEntry = {
  tactics: 0,
  openings: 0,
  studies: 0,
  lessons: 0,
  analyzed: 0,
  xp: 0,
};

const WEEK_LABELS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'] as const;

export interface WeekDayActivity {
  label: (typeof WEEK_LABELS)[number];
  dateKey: string;
  dayNum: number;
  done: boolean;
  isToday: boolean;
  isFuture: boolean;
  xp: number;
}

export interface RankInfo {
  title: string;
  shortTitle: string;
  minScore: number;
  nextTitle?: string;
  nextTitleGenitive?: string;
  nextMinScore?: number;
}

export interface DailyQuestStep {
  id: 'tactics' | 'openings' | 'study_or_lesson' | 'analysis_or_play';
  stepNumber: 1 | 2 | 3 | 4;
  title: string;
  subtitle: string;
  xpReward: number;
  done: boolean;
  status: 'done' | 'current' | 'upcoming';
  targetSection: NavSection;
}

export interface DailyQuestSummary {
  todayKey: string;
  todayEntry: DailyActivityEntry;
  todayXp: number;
  xpGoal: number;
  xpPct: number;
  dailyStreak: number;
  weekChain: WeekDayActivity[];
  steps: DailyQuestStep[];
  completedSteps: number;
  totalSteps: number;
  nextStep: DailyQuestStep;
  ctaLabel: string;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Formats a Date into local YYYY-MM-DD (never UTC, so day boundaries follow user's clock).
 */
export function getLocalDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function addDaysToLocalDate(date: Date, deltaDays: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + deltaDays);
}

export function isActivityActive(entry?: DailyActivityEntry): boolean {
  if (!entry) return false;
  return (
    entry.xp > 0 ||
    entry.tactics > 0 ||
    entry.openings > 0 ||
    entry.studies > 0 ||
    entry.lessons > 0 ||
    entry.analyzed > 0
  );
}

/**
 * Immutably records a completed training action into `profile.dailyActivity[YYYY-MM-DD]`
 * and awards honest XP.
 */
export function recordDailyActivity(
  profile: TrainingProfile,
  kind: DailyActivityKind,
  opts?: { count?: number; xpOverride?: number; now?: Date }
): TrainingProfile {
  const rawCount = opts?.count ?? 1;
  const count = Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 1;
  const rawXp = opts?.xpOverride ?? XP_REWARDS[kind] * count;
  const addXp = Number.isFinite(rawXp) && rawXp > 0 ? Math.round(rawXp) : 0;

  const dateKey = getLocalDateKey(opts?.now ?? new Date());
  const prevMap = profile.dailyActivity ?? {};
  const prev = prevMap[dateKey] ?? EMPTY_DAILY_ACTIVITY;

  const updatedEntry: DailyActivityEntry = {
    tactics: prev.tactics + (kind === 'tactics' ? count : 0),
    openings: prev.openings + (kind === 'openings' ? count : 0),
    studies: prev.studies + (kind === 'studies' ? count : 0),
    lessons: prev.lessons + (kind === 'lessons' ? count : 0),
    analyzed: prev.analyzed + (kind === 'analyzed' ? count : 0),
    xp: prev.xp + addXp,
  };

  return {
    ...profile,
    dailyActivity: {
      ...prevMap,
      [dateKey]: updatedEntry,
    },
    updatedAt: (opts?.now ?? new Date()).getTime(),
  };
}

/**
 * Computes consecutive active days ending today (or yesterday if user hasn't trained yet today).
 */
export function computeDailyStreak(
  dailyActivity?: Record<string, DailyActivityEntry>,
  now: Date = new Date()
): number {
  if (!dailyActivity) return 0;
  const todayKey = getLocalDateKey(now);
  const yesterdayKey = getLocalDateKey(addDaysToLocalDate(now, -1));

  let offset = 0;
  if (isActivityActive(dailyActivity[todayKey])) {
    offset = 0;
  } else if (isActivityActive(dailyActivity[yesterdayKey])) {
    offset = -1;
  } else {
    return 0;
  }

  let streak = 0;
  for (let i = 0; i < 1095; i++) {
    const key = getLocalDateKey(addDaysToLocalDate(now, offset - i));
    if (isActivityActive(dailyActivity[key])) {
      streak++;
    } else {
      break;
    }
  }
  return streak;
}

/**
 * Builds the Monday..Sunday 7-day activity chain for the current local week.
 */
export function getWeekActivityChain(
  dailyActivity?: Record<string, DailyActivityEntry>,
  now: Date = new Date()
): WeekDayActivity[] {
  const todayKey = getLocalDateKey(now);
  // JS getDay(): 0 = Sun, 1 = Mon .. 6 = Sat -> convert to 0 = Mon .. 6 = Sun
  const mondayOffset = (now.getDay() + 6) % 7;
  const monday = addDaysToLocalDate(now, -mondayOffset);

  const out: WeekDayActivity[] = [];
  for (let i = 0; i < 7; i++) {
    const d = addDaysToLocalDate(monday, i);
    const key = getLocalDateKey(d);
    const entry = dailyActivity?.[key];
    out.push({
      label: WEEK_LABELS[i],
      dateKey: key,
      dayNum: d.getDate(),
      done: isActivityActive(entry),
      isToday: key === todayKey,
      isFuture: i > mondayOffset,
      xp: entry?.xp ?? 0,
    });
  }
  return out;
}

/**
 * Maps 0..100 skill index to honest club rank tiers from DESIGN.md.
 */
export function getRankBySkillScore(overallScore: number): RankInfo {
  const score = Number.isFinite(overallScore) ? Math.max(0, Math.min(100, overallScore)) : 0;
  if (score >= 90) {
    return { title: 'Лига Гроссмейстера', shortTitle: 'Гроссмейстер', minScore: 90 };
  }
  if (score >= 75) {
    return {
      title: 'Лига Мастера',
      shortTitle: 'Мастер',
      minScore: 75,
      nextTitle: 'Гроссмейстер',
      nextTitleGenitive: 'Гроссмейстера',
      nextMinScore: 90,
    };
  }
  if (score >= 55) {
    return {
      title: 'Лига Кандидата',
      shortTitle: 'Кандидат',
      minScore: 55,
      nextTitle: 'Мастер',
      nextTitleGenitive: 'Мастера',
      nextMinScore: 75,
    };
  }
  if (score >= 35) {
    return {
      title: 'Лига Разрядника',
      shortTitle: 'Разрядник',
      minScore: 35,
      nextTitle: 'Кандидат',
      nextTitleGenitive: 'Кандидата',
      nextMinScore: 55,
    };
  }
  return {
    title: 'Лига Новичка',
    shortTitle: 'Новичок',
    minScore: 0,
    nextTitle: 'Разрядник',
    nextTitleGenitive: 'Разрядника',
    nextMinScore: 35,
  };
}

/**
 * Builds the 4-step Daily Quest Path directly from real Dexie state.
 */
export function buildDailyQuestPlan(params: {
  trainingProfile: TrainingProfile;
  srsCards: SrsCard[];
  woodpeckerSets: WoodpeckerSet[];
  games: GameRecord[];
  now?: Date;
}): DailyQuestSummary {
  const { trainingProfile, srsCards, woodpeckerSets, games } = params;
  const now = params.now ?? new Date();
  const todayKey = getLocalDateKey(now);
  const dailyActivity = trainingProfile.dailyActivity ?? {};
  const todayEntry = dailyActivity[todayKey] ?? EMPTY_DAILY_ACTIVITY;

  const dueOpenings = getDueCards(srsCards, 'opening', now.getTime());
  const dueMistakes = getDueCards(srsCards, 'tactic_mistake', now.getTime());
  const activeWp = woodpeckerSets[0];

  // Step 1: Tactics / Woodpecker (target: 5 solved today)
  const tacticsDone = todayEntry.tactics >= 5;
  const tacticsRemaining = Math.max(0, 5 - todayEntry.tactics);
  let step1Title = 'Разминка: 5 тактических задач';
  let step1Sub = tacticsDone
    ? `Решено сегодня: ${todayEntry.tactics}`
    : `Осталось ${tacticsRemaining} из 5, калибровка ${trainingProfile.puzzleRating} Elo`;

  if (activeWp) {
    const cycle = activeWp.cycles[activeWp.currentCycleIndex];
    const doneInSet = Math.min(activeWp.currentPuzzleIndex, activeWp.puzzleIds.length);
    step1Title = `Метод Дятла: ${activeWp.name}`;
    step1Sub = tacticsDone
      ? `Сегодня решено ${todayEntry.tactics}, цикл #${cycle?.cycleNum ?? 1}`
      : `Цикл #${cycle?.cycleNum ?? 1} (${doneInSet}/${activeWp.puzzleIds.length}), ${formatDurationRu(cycle?.durationSec ?? 0)}`;
  } else if (dueMistakes.length > 0 && !tacticsDone) {
    step1Title = `Закрыть ошибки SRS (${dueMistakes.length})`;
    step1Sub = `Решено ${todayEntry.tactics}/5 сегодня`;
  }

  // Step 2: Openings SRS (target: 1 branch reviewed today)
  const openingsDone = todayEntry.openings >= 1;
  const step2Title =
    dueOpenings.length > 0
      ? `Повторить дебюты SRS (${dueOpenings.length})`
      : 'Отработать 1 ветку репертуара';
  const step2Sub = openingsDone
    ? `Пройдено веток сегодня: ${todayEntry.openings}`
    : dueOpenings.length > 0
      ? 'Интервальное повторение SM-2'
      : '18 встроенных дебютов и свои PGN';

  // Step 3: Study or Lesson of the day (target: 1 study or lesson today)
  const studyOrLessonDone = todayEntry.studies + todayEntry.lessons >= 1;
  const completedLessons = trainingProfile.completedLessonIds.length;
  const completedStudies = trainingProfile.completedStudyIds.length;
  const preferLesson = completedLessons < 24 && completedLessons * 2 <= completedStudies;
  const step3Target: NavSection = preferLesson ? 'lessons' : 'studies';
  const step3Title = preferLesson ? 'Интерактивный урок дня' : 'Классический этюд дня';
  const step3Sub = studyOrLessonDone
    ? `Завершено сегодня: ${todayEntry.studies + todayEntry.lessons}`
    : preferLesson
      ? `Пройдено ${completedLessons} из 24 уроков`
      : `Пройдено ${completedStudies} из 48 этюдов с Stockfish 19`;

  // Step 4: Analysis or Sparring (target: 1 analyzed game or sparring today)
  const analysisDone = todayEntry.analyzed >= 1;
  const unanalyzedGame = games.find((g) => !g.analyzed);
  const step4Target: NavSection = unanalyzedGame ? 'analyze' : 'play';
  const step4Title = unanalyzedGame ? 'Разобрать партию в Stockfish 19' : 'Спарринг с двойником';
  const step4Sub = analysisDone
    ? `Выполнено сегодня: ${todayEntry.analyzed}`
    : unanalyzedGame
      ? `В очереди: ${unanalyzedGame.title}`
      : 'Тренировка стиля и анти-дебюта';

  const rawSteps: Array<Omit<DailyQuestStep, 'status'>> = [
    {
      id: 'tactics',
      stepNumber: 1,
      title: step1Title,
      subtitle: step1Sub,
      xpReward: 60,
      done: tacticsDone,
      targetSection: 'tactics',
    },
    {
      id: 'openings',
      stepNumber: 2,
      title: step2Title,
      subtitle: step2Sub,
      xpReward: 50,
      done: openingsDone,
      targetSection: 'openings',
    },
    {
      id: 'study_or_lesson',
      stepNumber: 3,
      title: step3Title,
      subtitle: step3Sub,
      xpReward: 50,
      done: studyOrLessonDone,
      targetSection: step3Target,
    },
    {
      id: 'analysis_or_play',
      stepNumber: 4,
      title: step4Title,
      subtitle: step4Sub,
      xpReward: 40,
      done: analysisDone,
      targetSection: step4Target,
    },
  ];

  let foundCurrent = false;
  const steps: DailyQuestStep[] = rawSteps.map((s) => {
    if (s.done) return { ...s, status: 'done' };
    if (!foundCurrent) {
      foundCurrent = true;
      return { ...s, status: 'current' };
    }
    return { ...s, status: 'upcoming' };
  });

  const completedSteps = steps.filter((s) => s.done).length;
  const nextStep = steps.find((s) => !s.done) ?? steps[0];
  const todayXp = todayEntry.xp;
  const xpPct = Math.min(100, Math.round((todayXp / DAILY_XP_GOAL) * 100));

  const ctaLabel =
    completedSteps < steps.length
      ? `Продолжить шаг ${nextStep.stepNumber}`
      : 'Маршрут выполнен — решать ещё';

  return {
    todayKey,
    todayEntry,
    todayXp,
    xpGoal: DAILY_XP_GOAL,
    xpPct,
    dailyStreak: computeDailyStreak(dailyActivity, now),
    weekChain: getWeekActivityChain(dailyActivity, now),
    steps,
    completedSteps,
    totalSteps: steps.length,
    nextStep,
    ctaLabel,
  };
}
