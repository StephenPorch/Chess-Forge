import React, { useMemo } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Crosshair,
  Flame,
  GraduationCap,
  LineChart,
  Sparkles,
  Swords,
  Target,
  Upload,
  Wand2,
} from 'lucide-react';
import type { GameRecord, NavSection } from '../types/chess';
import type { OpponentProfile } from '../types/scouting';
import type { SrsCard, TrainingProfile, WoodpeckerSet } from '../types/training';
import { getDueCards } from '../training/srs';
import { computeUserSkillSummary } from '../training/skillRadar';
import { formatDurationRu } from '../training/woodpecker';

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
  { key: 'openings', label: 'Дебюты SRS' },
  { key: 'theory', label: 'Уроки' },
  { key: 'endgame', label: 'Этюды' },
  { key: 'analysis', label: 'Анализ PGN' },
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

  const dueOpenings = useMemo(() => getDueCards(srsCards, 'opening'), [srsCards]);
  const dueMistakes = useMemo(() => getDueCards(srsCards, 'tactic_mistake'), [srsCards]);
  const totalDue = dueOpenings.length + dueMistakes.length;

  const activeWp = woodpeckerSets[0];

  // Clean 6-axis Skill Radar SVG
  const vbW = 340;
  const vbH = 276;
  const cx = vbW / 2;
  const cy = vbH / 2 + 2;
  const radius = 86;
  const pointAt = (i: number, pct: number) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / SKILL_AXES.length;
    const r = (Math.max(8, Math.min(100, pct)) / 100) * radius;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  };
  const skillPoly = SKILL_AXES.map((ax, i) => {
    const p = pointAt(i, skills[ax.key]);
    return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  }).join(' ');

  return (
    <div className="mx-auto w-full max-w-[1440px] flex-1 space-y-5 p-4 lg:p-6">
      {/* HERO & QUICK ACTIONS */}
      <section className="cf-card p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
              <Sparkles className="h-3.5 w-3.5" /> Центр подготовки ChessForge
            </div>
            <h1 className="text-xl font-bold tracking-tight">Ваш шахматный прогресс и план на сегодня</h1>
            <p className="text-xs text-[var(--text-secondary)]">
              Офлайн-студия: Stockfish 19 WASM · 3 865 ECO · 2 227 тактик · 18 дебютов SRS · 48 этюдов · 24 урока · 6 легенд.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onOpenImport} className="cf-btn text-xs">
              <Upload className="h-3.5 w-3.5" /> Импорт PGN / Lichess
            </button>
            <button type="button" onClick={() => onNavigate('play')} className="cf-btn text-xs">
              <Swords className="h-3.5 w-3.5" /> Спарринг с двойником
            </button>
            <button type="button" onClick={() => onNavigate('tactics')} className="cf-btn cf-btn-primary text-xs">
              <Crosshair className="h-3.5 w-3.5" /> Решать тактику
            </button>
          </div>
        </div>

        {/* 4 KPI Strip */}
        <div className="mt-5 grid grid-cols-2 gap-2.5 sm:gap-3.5 xl:grid-cols-4">
          <button
            type="button"
            onClick={() => onNavigate('tactics')}
            className="cf-elevated flex min-w-0 items-center justify-between p-3 text-left transition hover:border-[var(--accent-primary)] sm:p-4"
          >
            <div className="min-w-0">
              <div className="text-[11px] text-[var(--text-muted)]">Тактический рейтинг</div>
              <div className="mt-1 font-mono text-xl font-bold text-[var(--accent-primary)] sm:text-2xl">
                {trainingProfile.puzzleRating}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                Решено {trainingProfile.solvedCount} · серия 🔥{trainingProfile.streak}
              </div>
            </div>
            <Crosshair className="hidden h-7 w-7 shrink-0 text-[var(--accent-primary)] opacity-75 sm:block" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate(dueOpenings.length >= dueMistakes.length ? 'openings' : 'tactics')}
            className="cf-elevated flex min-w-0 items-center justify-between p-3 text-left transition hover:border-[var(--accent-primary)] sm:p-4"
          >
            <div className="min-w-0">
              <div className="text-[11px] text-[var(--text-muted)]">К повторению (SRS)</div>
              <div className="mt-1 font-mono text-xl font-bold text-[var(--accent-emerald)] sm:text-2xl">
                {totalDue}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                Дебюты: {dueOpenings.length} · Ошибки: {dueMistakes.length}
              </div>
            </div>
            <BookOpen className="hidden h-7 w-7 shrink-0 text-[var(--accent-emerald)] opacity-75 sm:block" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('lessons')}
            className="cf-elevated flex min-w-0 items-center justify-between p-3 text-left transition hover:border-[var(--accent-primary)] sm:p-4"
          >
            <div className="min-w-0">
              <div className="text-[11px] text-[var(--text-muted)]">Уроки и этюды</div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-1 font-mono text-xl font-bold sm:text-2xl">
                <span>
                  {trainingProfile.completedLessonIds.length}
                  <span className="text-xs font-normal text-[var(--text-muted)] sm:text-sm">/24</span>
                </span>
                <span className="text-xs text-[var(--border-strong)] sm:text-sm">·</span>
                <span>
                  {trainingProfile.completedStudyIds.length}
                  <span className="text-xs font-normal text-[var(--text-muted)] sm:text-sm">/48</span>
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">Курс и классика эндшпиля</div>
            </div>
            <GraduationCap className="hidden h-7 w-7 shrink-0 text-[var(--accent-azure)] opacity-75 sm:block" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('scouting')}
            className="cf-elevated flex min-w-0 items-center justify-between p-3 text-left transition hover:border-[var(--accent-primary)] sm:p-4"
          >
            <div className="min-w-0">
              <div className="text-[11px] text-[var(--text-muted)]">Партии и досье</div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5 font-mono text-xl font-bold sm:text-2xl">
                <span>{games.length}</span>
                <span className="text-xs font-normal text-[var(--text-muted)]">
                  · {opponents.filter((o) => !o.isLegend).length + 6} профилей
                </span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                Разобрано SF: {games.filter((g) => g.analyzed).length} · Зевков: {trainingProfile.customPuzzles.length}
              </div>
            </div>
            <Target className="hidden h-7 w-7 shrink-0 text-[var(--accent-primary)] opacity-75 sm:block" />
          </button>
        </div>
      </section>

      {/* ROW 2: SKILL RADAR + DAILY TRAINING PLAN */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[400px_minmax(0,1fr)]">
        {/* Skill Radar Card */}
        <section className="cf-card space-y-3 p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Радар навыков</h2>
            <span className="rounded-md bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--accent-primary)]">
              Индекс {skills.overallScore}/100
            </span>
          </div>

          <svg viewBox={`0 0 ${vbW} ${vbH}`} className="mx-auto w-full max-w-[330px] select-none">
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
              return <line key={i} x1={cx} y1={cy} x2={p.x} y2={p.y} stroke="var(--border-subtle)" strokeWidth="0.9" />;
            })}
            <polygon
              points={skillPoly}
              fill="rgba(54, 185, 132, 0.22)"
              stroke="var(--accent-emerald)"
              strokeWidth="2.2"
              strokeLinejoin="round"
            />
            {SKILL_AXES.map((ax, i) => {
              const val = skills[ax.key];
              const vp = pointAt(i, val);
              const a = -Math.PI / 2 + (i * 2 * Math.PI) / SKILL_AXES.length;
              const lx = cx + (radius + 24) * Math.cos(a);
              const ly = cy + (radius + 24) * Math.sin(a);
              const anchor = Math.abs(Math.cos(a)) < 0.2 ? 'middle' : Math.cos(a) > 0 ? 'start' : 'end';
              const dy = Math.sin(a) < -0.7 ? -6 : Math.sin(a) > 0.7 ? 10 : 0;
              return (
                <g key={ax.key}>
                  <circle cx={vp.x} cy={vp.y} r={3.6} fill="var(--accent-emerald)" stroke="var(--bg-surface)" strokeWidth="1.4" />
                  <text x={lx} y={ly + dy} textAnchor={anchor} dominantBaseline="middle" fill="var(--text-secondary)" fontSize="11" fontWeight="600">
                    {ax.label}
                  </text>
                  <text x={lx} y={ly + dy + 13} textAnchor={anchor} dominantBaseline="middle" fill="var(--accent-emerald)" fontSize="10.5" fontWeight="700" fontFamily="ui-monospace, monospace">
                    {val}
                  </text>
                </g>
              );
            })}
          </svg>
        </section>

        {/* Daily Plan & Recent Activity */}
        <div className="space-y-5">
          {/* Actionable Daily Plan */}
          <section className="cf-card space-y-3 p-5">
            <h2 className="text-sm font-semibold">План тренировки на сегодня</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <button
                type="button"
                onClick={() => onNavigate('tactics')}
                className="cf-elevated flex items-center justify-between gap-3 p-3.5 text-left transition hover:border-[var(--accent-primary)]"
              >
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
                    <Flame className="h-4 w-4" />
                  </span>
                  <div>
                    <div className="text-xs font-semibold">
                      {activeWp
                        ? `Метод Дятла: ${activeWp.name}`
                        : dueMistakes.length > 0
                          ? `Закрыть ошибки SRS (${dueMistakes.length})`
                          : 'Разминка: 10 адаптивных тактик'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {activeWp
                        ? `Цикл #${activeWp.cycles[activeWp.currentCycleIndex]?.cycleNum ?? 1} · ${Math.min(activeWp.currentPuzzleIndex, activeWp.puzzleIds.length)}/${activeWp.puzzleIds.length} · ${formatDurationRu(activeWp.cycles[activeWp.currentCycleIndex]?.durationSec ?? 0)}`
                        : `Калибровка под ${trainingProfile.puzzleRating} Elo`}
                    </div>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </button>

              <button
                type="button"
                onClick={() => onNavigate('openings')}
                className="cf-elevated flex items-center justify-between gap-3 p-3.5 text-left transition hover:border-[var(--accent-primary)]"
              >
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-emerald-soft)] text-[var(--accent-emerald)]">
                    <BookOpen className="h-4 w-4" />
                  </span>
                  <div>
                    <div className="text-xs font-semibold">
                      {dueOpenings.length > 0
                        ? `Повторить дебюты по SRS (${dueOpenings.length})`
                        : 'Отработать 1 ветку репертуара'}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      18 встроенных дебютов + импорт своих PGN
                    </div>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </button>

              <button
                type="button"
                onClick={() => onNavigate('studies')}
                className="cf-elevated flex items-center justify-between gap-3 p-3.5 text-left transition hover:border-[var(--accent-primary)]"
              >
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-azure-soft)] text-[var(--accent-azure)]">
                    <Wand2 className="h-4 w-4" />
                  </span>
                  <div>
                    <div className="text-xs font-semibold">Эндшпиль дня (Рети / Лусена / Филидор)</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Пройдено {trainingProfile.completedStudyIds.length} из 48 · с доигрыванием vs SF 19
                    </div>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </button>

              <button
                type="button"
                onClick={() => onNavigate('scouting')}
                className="cf-elevated flex items-center justify-between gap-3 p-3.5 text-left transition hover:border-[var(--accent-primary)]"
              >
                <div className="flex items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]">
                    <Target className="h-4 w-4" />
                  </span>
                  <div>
                    <div className="text-xs font-semibold">Скаутинг и спарринг с двойником</div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      Изучите Style DNA соперника и отработайте анти-дебют
                    </div>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </button>
            </div>
          </section>

          {/* Recent Library Games */}
          <section className="cf-card space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <LineChart className="h-4 w-4 text-[var(--accent-primary)]" /> Недавние партии в библиотеке
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('analyze')}
                className="cf-btn cf-btn-ghost px-2 py-1 text-xs"
              >
                Открыть все ({games.length})
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {games.slice(0, 4).map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    onSelectGame(g.id);
                    onNavigate('analyze');
                  }}
                  className="cf-elevated flex items-center justify-between gap-2 p-3 text-left transition hover:border-[var(--accent-primary)]"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold">{g.title}</div>
                    <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                      <span className="font-mono font-bold text-[var(--text-secondary)]">{g.result}</span>
                      {g.eco && <span className="font-mono text-[var(--accent-primary)]">{g.eco.code}</span>}
                      <span>{Math.max(0, Math.ceil((g.mainlineIds.length - 1) / 2))} ход.</span>
                    </div>
                  </div>
                  {g.analyzed ? (
                    <span className="flex shrink-0 items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" /> {g.whiteAccuracy}%
                    </span>
                  ) : (
                    <span className="shrink-0 text-[10px] text-[var(--text-muted)]">Открыть →</span>
                  )}
                </button>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
