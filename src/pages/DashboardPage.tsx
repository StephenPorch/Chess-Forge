import React, { useMemo } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  Crosshair,
  Flame,
  LineChart,
  Target,
  Upload,
  Wand2,
  Zap,
} from 'lucide-react';
import type { GameRecord, NavSection } from '../types/chess';
import type { OpponentProfile } from '../types/scouting';
import type { SrsCard, TrainingProfile, WoodpeckerSet } from '../types/training';
import { buildDailyQuestPlan, getRankBySkillScore } from '../training/dailyQuest';
import { computeUserSkillSummary } from '../training/skillRadar';
import { getDueCards } from '../training/srs';

interface DashboardPageProps {
  games: GameRecord[];
  opponents: OpponentProfile[];
  trainingProfile: TrainingProfile;
  srsCards: SrsCard[];
  woodpeckerSets: WoodpeckerSet[];
  onNavigate: (section: NavSection) => void;
  onSelectGame: (gameId: string) => void;
  onOpenImport: () => void;
}

const SKILL_AXES = [
  { key: 'tactics', label: 'Тактика' },
  { key: 'openings', label: 'Дебюты' },
  { key: 'theory', label: 'Уроки' },
  { key: 'endgame', label: 'Этюды' },
  { key: 'analysis', label: 'Анализ' },
  { key: 'scouting', label: 'Скаутинг' },
] as const;

export const DashboardPage: React.FC<DashboardPageProps> = ({
  games,
  opponents,
  trainingProfile,
  srsCards,
  woodpeckerSets,
  onNavigate,
  onSelectGame,
  onOpenImport,
}) => {
  const skills = useMemo(
    () =>
      computeUserSkillSummary({
        trainingProfile,
        srsCards,
        woodpeckerSets,
        games,
        opponents,
      }),
    [trainingProfile, srsCards, woodpeckerSets, games, opponents]
  );

  const quest = useMemo(
    () =>
      buildDailyQuestPlan({
        trainingProfile,
        srsCards,
        woodpeckerSets,
        games,
      }),
    [trainingProfile, srsCards, woodpeckerSets, games]
  );

  const rank = useMemo(() => getRankBySkillScore(skills.overallScore), [skills.overallScore]);
  const dueOpenings = useMemo(() => getDueCards(srsCards, 'opening'), [srsCards]);
  const activeWp = woodpeckerSets[0];
  const customOpponentsCount = opponents.filter((o) => !o.isLegend).length;

  // 6-axis Skill Radar SVG
  const vbW = 320;
  const vbH = 258;
  const cx = vbW / 2;
  const cy = vbH / 2 + 2;
  const radius = 80;
  const pointAt = (i: number, pct: number) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / SKILL_AXES.length;
    const r = (Math.max(8, Math.min(100, pct)) / 100) * radius;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  };
  const skillPoly = SKILL_AXES.map((ax, i) => {
    const p = pointAt(i, skills[ax.key]);
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(' ');

  const moduleCards: Array<{
    id: string;
    title: string;
    description: string;
    metric: string;
    section: NavSection;
    icon: React.FC<{ className?: string }>;
  }> = [
    {
      id: 'tactics',
      title: activeWp ? activeWp.name : 'Адаптивная тактика',
      description: activeWp
        ? `Цикл #${activeWp.cycles[activeWp.currentCycleIndex]?.cycleNum ?? 1}, закрепление мотивов на скорость`
        : 'Подбор задач под текущий рейтинг и очередь ошибок',
      metric: activeWp
        ? `${Math.min(activeWp.currentPuzzleIndex, activeWp.puzzleIds.length)} / ${activeWp.puzzleIds.length}`
        : `${trainingProfile.puzzleRating} Elo`,
      section: 'tactics',
      icon: Crosshair,
    },
    {
      id: 'openings',
      title: 'Дебюты SRS',
      description:
        dueOpenings.length > 0
          ? 'Ветки ждут интервального повторения по SM-2'
          : '18 встроенных дебютов и импорт собственного репертуара',
      metric: dueOpenings.length > 0 ? `${dueOpenings.length} повтор` : '18 линий',
      section: 'openings',
      icon: BookOpen,
    },
    {
      id: 'studies',
      title: 'Этюды и уроки',
      description: 'Классические окончания с доигрыванием против Stockfish 19',
      metric: `${trainingProfile.completedStudyIds.length}/48 этюдов`,
      section: 'studies',
      icon: Wand2,
    },
    {
      id: 'scouting',
      title: 'Досье и двойники',
      description: 'Стилевой профиль, анти-дебют и спарринг против легенд',
      metric: `${customOpponentsCount + 6} профилей`,
      section: 'scouting',
      icon: Target,
    },
  ];

  return (
    <div className="mx-auto w-full max-w-[1380px] flex-1 space-y-4 px-3 py-2.5 sm:px-4 sm:py-4 lg:space-y-6 lg:px-6 lg:py-6">
      {/* TOP GRID: League + 7-day chain (left) & Daily Quest Path (right) */}
      <div className="cf-mobile-stage flex flex-col justify-start gap-2.5 lg:grid lg:grid-cols-[400px_minmax(0,1fr)] lg:items-start lg:gap-6">
        {/* League & 7-Day Activity Chain (Obsidian Club) */}
        <section className="cf-card-hero p-3.5 sm:p-5">
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0">
              <h1 className="font-display text-xl font-semibold leading-tight tracking-tight text-[var(--text-primary)] sm:text-2xl">
                {rank.title}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1 font-medium text-[var(--accent-streak)]">
                  <Flame className="h-3.5 w-3.5 fill-current" />
                  <span className="cf-num font-mono font-bold">{quest.dailyStreak}</span>
                  <span>дн. подряд</span>
                </span>
                <span className="cf-num font-mono font-semibold text-[var(--text-primary)]">
                  {trainingProfile.puzzleRating} Elo
                </span>
              </div>
            </div>

            <div className="shrink-0 rounded-xl bg-[var(--accent-primary-soft)] px-2.5 py-1.5 text-right">
              <div className="cf-num font-mono text-sm font-bold leading-none text-[var(--accent-primary)]">
                {skills.overallScore}
                <span className="text-[11px] font-semibold opacity-75">/100</span>
              </div>
              {rank.nextTitle && rank.nextMinScore !== undefined && (
                <div className="mt-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                  до {rank.nextTitleGenitive ?? rank.nextTitle}: {Math.max(0, rank.nextMinScore - skills.overallScore)}
                </div>
              )}
            </div>
          </div>

          {/* 7-day chain Пн..Вс */}
          <div
            className="mt-3 grid grid-cols-7 gap-1 sm:mt-4 sm:gap-1.5"
            aria-label="Активность за текущую неделю"
          >
            {quest.weekChain.map((day) => {
              const circleClass = day.isToday
                ? day.done
                  ? 'bg-[var(--accent-primary)] border-[var(--accent-primary)] text-[var(--accent-primary-ink)]'
                  : 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)] text-[var(--accent-primary)]'
                : day.done
                  ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)] text-[var(--accent-primary)]'
                  : 'bg-[var(--bg-primary)] border-[var(--border-subtle)] text-[var(--text-muted)]';

              return (
                <div
                  key={day.dateKey}
                  className="flex flex-col items-center gap-1 sm:gap-1.5"
                  title={`${day.label} (${day.dateKey}): ${day.xp} XP`}
                >
                  <div
                    className={`cf-num flex h-7 w-7 items-center justify-center rounded-full border font-mono text-[11px] font-bold transition sm:h-8 sm:w-8 ${circleClass} ${
                      day.isFuture ? 'opacity-45' : ''
                    }`}
                  >
                    {day.done ? <Check className="h-3.5 w-3.5 stroke-[2.75]" /> : day.dayNum}
                  </div>
                  <span
                    className={`text-[10px] font-semibold ${
                      day.isToday ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {day.label}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Compact stats strip without nested bordered boxes */}
          <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[var(--border-subtle)] pt-2.5 sm:mt-4 sm:pt-3.5">
            <button
              type="button"
              onClick={() => onNavigate('tactics')}
              className="rounded-xl bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left transition hover:bg-[var(--bg-hover)] sm:py-2"
            >
              <div className="text-[11px] text-[var(--text-muted)]">Задачи</div>
              <div className="cf-num mt-0.5 font-mono text-sm font-bold text-[var(--text-primary)] sm:text-base">
                {trainingProfile.solvedCount}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('openings')}
              className="rounded-xl bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left transition hover:bg-[var(--bg-hover)] sm:py-2"
            >
              <div className="text-[11px] text-[var(--text-muted)]">SRS повтор</div>
              <div className="cf-num mt-0.5 font-mono text-sm font-bold text-[var(--accent-azure)] sm:text-base">
                {dueOpenings.length}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('analyze')}
              className="rounded-xl bg-[var(--bg-elevated)] px-2.5 py-1.5 text-left transition hover:bg-[var(--bg-hover)] sm:py-2"
            >
              <div className="text-[11px] text-[var(--text-muted)]">Партии</div>
              <div className="cf-num mt-0.5 font-mono text-sm font-bold text-[var(--text-primary)] sm:text-base">
                {games.length}
              </div>
            </button>
          </div>
        </section>

        {/* Daily Quest Path (Pulse Arena) */}
        <section className="cf-card p-3.5 sm:p-5">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-base font-bold tracking-tight">Маршрут дня</h2>
              <span className="cf-num font-mono text-xs font-semibold text-[var(--text-muted)]">
                {quest.completedSteps} из {quest.totalSteps}
              </span>
            </div>
            <span className="cf-num font-mono text-xs font-bold text-[var(--accent-primary)]">
              {quest.todayXp} / {quest.xpGoal} XP
            </span>
          </div>

          <div
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[var(--bg-primary)] sm:mt-2.5 sm:h-2.5"
            role="progressbar"
            aria-valuenow={quest.todayXp}
            aria-valuemin={0}
            aria-valuemax={quest.xpGoal}
            aria-label="Дневной прогресс XP"
          >
            <div
              className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-300 ease-out"
              style={{ width: `${Math.max(quest.xpPct, quest.todayXp > 0 ? 6 : 0)}%` }}
            />
          </div>

          {/* 4-Step Vertical Quest Path */}
          <div className="relative mt-2.5 space-y-1.5 sm:mt-4 sm:space-y-2">
            <div
              className="pointer-events-none absolute bottom-5 left-[24px] top-5 w-0.5 bg-[var(--border-strong)] sm:bottom-6 sm:left-[25px] sm:top-6"
              aria-hidden="true"
            />
            {quest.steps.map((step) => {
              const isCurrent = step.status === 'current';
              const isDone = step.status === 'done';
              return (
                <button
                  key={step.id}
                  type="button"
                  onClick={() => onNavigate(step.targetSection)}
                  className={`relative flex min-h-[48px] w-full items-center gap-2.5 rounded-xl border px-2.5 py-1.5 text-left transition sm:min-h-[58px] sm:gap-3 sm:rounded-2xl sm:px-3 sm:py-2.5 ${
                    isCurrent
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-transparent bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span
                    className={`cf-num relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 font-mono text-[11px] font-extrabold sm:h-7 sm:w-7 sm:text-xs ${
                      isDone
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]'
                        : isCurrent
                          ? 'border-[var(--accent-primary)] bg-[var(--bg-primary)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                    }`}
                  >
                    {isDone ? <Check className="h-3.5 w-3.5 stroke-[3]" /> : step.stepNumber}
                  </span>

                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate text-[12.5px] font-semibold leading-snug sm:text-[13px] ${
                        isDone ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {step.title}
                    </span>
                    <span className="block truncate text-[11px] text-[var(--text-muted)] sm:mt-0.5 sm:text-[11.5px]">
                      {step.subtitle}
                    </span>
                  </span>

                  <span
                    className={`cf-num shrink-0 rounded-lg px-2 py-0.5 font-mono text-[10.5px] font-bold sm:py-1 sm:text-[11px] ${
                      isDone
                        ? 'bg-[var(--accent-emerald-soft)] text-[var(--accent-emerald)]'
                        : 'bg-[var(--accent-streak-soft)] text-[var(--accent-streak)]'
                    }`}
                  >
                    {isDone ? 'Готово' : `+${step.xpReward} XP`}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Single Primary CTA on Screen */}
          <div className="mt-3 sm:mt-4">
            <button
              type="button"
              onClick={() => onNavigate(quest.nextStep.targetSection)}
              className="cf-btn cf-btn-primary cf-btn-touch w-full text-sm"
            >
              <Zap className="h-4 w-4 shrink-0" />
              <span>{quest.ctaLabel}</span>
            </button>
          </div>
        </section>
      </div>

      {/* HORIZONTAL SWIPE RAIL ON MOBILE / 4-COL GRID ON DESKTOP */}
      <section aria-label="Модули подготовки">
        <div className="mb-2.5 flex items-center justify-between px-0.5">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--text-muted)]">
            Модули подготовки
          </h2>
          <span className="text-[11px] text-[var(--text-muted)] lg:hidden">Свайп →</span>
        </div>

        <div className="cf-hscroll flex snap-x snap-mandatory gap-2.5 pb-1 lg:grid lg:grid-cols-4 lg:gap-4 lg:overflow-visible lg:pb-0">
          {moduleCards.map(({ id, title, description, metric, section, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(section)}
              className="cf-card flex min-h-[126px] w-[224px] shrink-0 snap-start flex-col justify-between gap-3 p-3.5 text-left transition hover:border-[var(--border-strong)] lg:w-auto lg:p-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-display truncate text-[17px] font-semibold leading-tight text-[var(--text-primary)]">
                    {title}
                  </h3>
                  <Icon className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                </div>
                <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {description}
                </p>
              </div>
              <div className="flex items-center justify-between font-mono text-xs font-bold text-[var(--accent-primary)]">
                <span className="cf-num">{metric}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* SKILL RADAR & RECENT GAMES */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[360px_minmax(0,1fr)] lg:gap-6">
        {/* Skill Radar */}
        <section className="cf-card p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold">Радар навыков</h2>
            <span className="cf-num rounded-lg bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--text-secondary)]">
              {skills.overallScore}/100
            </span>
          </div>

          <svg viewBox={`0 0 ${vbW} ${vbH}`} className="mx-auto mt-2 w-full max-w-[300px] select-none">
            {[25, 50, 75, 100].map((ring) => (
              <polygon
                key={ring}
                points={SKILL_AXES.map((_, i) => {
                  const p = pointAt(i, ring);
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                }).join(' ')}
                fill="none"
                stroke="var(--border-subtle)"
                strokeWidth={ring === 50 ? '1.1' : '0.8'}
                strokeDasharray={ring === 50 ? '3 3' : undefined}
              />
            ))}
            {SKILL_AXES.map((_, i) => {
              const p = pointAt(i, 100);
              return (
                <line
                  key={i}
                  x1={cx}
                  y1={cy}
                  x2={p.x}
                  y2={p.y}
                  stroke="var(--border-subtle)"
                  strokeWidth="0.9"
                />
              );
            })}
            <polygon
              points={skillPoly}
              fill="var(--accent-primary)"
              fillOpacity={0.18}
              stroke="var(--accent-primary)"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            {SKILL_AXES.map((ax, i) => {
              const val = skills[ax.key];
              const vp = pointAt(i, val);
              const a = -Math.PI / 2 + (i * 2 * Math.PI) / SKILL_AXES.length;
              const lx = cx + (radius + 22) * Math.cos(a);
              const ly = cy + (radius + 22) * Math.sin(a);
              const anchor =
                Math.abs(Math.cos(a)) < 0.2 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end';
              const dy = Math.sin(a) < -0.7 ? -6 : Math.sin(a) > 0.7 ? 9 : 0;
              return (
                <g key={ax.key}>
                  <circle
                    cx={vp.x}
                    cy={vp.y}
                    r={3.5}
                    fill="var(--accent-primary)"
                    stroke="var(--bg-surface)"
                    strokeWidth="1.4"
                  />
                  <text
                    x={lx}
                    y={ly + dy}
                    textAnchor={anchor}
                    dominantBaseline="middle"
                    fill="var(--text-secondary)"
                    fontSize="11"
                    fontWeight="600"
                  >
                    {ax.label}
                  </text>
                  <text
                    x={lx}
                    y={ly + dy + 13}
                    textAnchor={anchor}
                    dominantBaseline="middle"
                    fill="var(--accent-primary)"
                    fontSize="10.5"
                    fontWeight="700"
                    fontFamily="ui-monospace, monospace"
                  >
                    {val}
                  </text>
                </g>
              );
            })}
          </svg>
        </section>

        {/* Recent Games */}
        <section className="cf-card overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-4 py-3.5 sm:px-5">
            <h2 className="flex items-center gap-2 text-sm font-bold">
              <LineChart className="h-4 w-4 text-[var(--accent-primary)]" />
              <span>Недавние партии</span>
            </h2>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onOpenImport}
                className="cf-btn cf-btn-compact text-xs"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Импорт</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('analyze')}
                className="cf-btn cf-btn-ghost cf-btn-compact text-xs text-[var(--text-secondary)]"
              >
                Все ({games.length})
              </button>
            </div>
          </div>

          <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
            {games.slice(0, 5).map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => {
                  onSelectGame(g.id);
                  onNavigate('analyze');
                }}
                className="flex min-h-[54px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition hover:bg-[var(--bg-elevated)] sm:px-5"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                    {g.title}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2.5 text-[11.5px] text-[var(--text-muted)]">
                    <span className="cf-num font-mono font-bold text-[var(--text-secondary)]">
                      {g.result}
                    </span>
                    {g.eco && (
                      <span className="font-mono font-semibold text-[var(--accent-primary)]">
                        {g.eco.code}
                      </span>
                    )}
                    <span className="cf-num">
                      {Math.max(0, Math.ceil((g.mainlineIds.length - 1) / 2))} ход.
                    </span>
                  </div>
                </div>

                {g.analyzed ? (
                  <span className="cf-num flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent-emerald-soft)] px-2 py-1 font-mono text-[11px] font-bold text-[var(--accent-emerald)]">
                    <CheckCircle2 className="h-3 w-3" />
                    {g.whiteAccuracy}%
                  </span>
                ) : (
                  <span className="shrink-0 text-xs font-medium text-[var(--text-muted)]">
                    Анализ →
                  </span>
                )}
              </button>
            ))}

            {games.length === 0 && (
              <div className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">
                Импортируйте PGN-файл или партии с Lichess / Chess.com для разбора в Stockfish 19.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
