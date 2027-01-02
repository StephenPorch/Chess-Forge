import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  GraduationCap,
  Lightbulb,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { BoardArrow, PieceSymbol, Square, UserPreferences } from '../types/chess';
import type { LessonItem, LessonTrack, TrainingProfile } from '../types/training';
import { loadLessonsLibrary } from '../storage/contentLoader';
import { recordDailyActivity } from '../training/dailyQuest';
import { formatSan } from '../utils/notation';
import { playChessSound } from '../utils/sound';
import { useHangingCheck } from '../utils/useHangingCheck';
import { InteractiveBoard } from '../components/InteractiveBoard';

interface LessonsPageProps {
  prefs: UserPreferences;
  trainingProfile: TrainingProfile;
  onUpdateProfile: (next: TrainingProfile) => void;
}

const TRACKS: Array<{ id: LessonTrack; label: string }> = [
  { id: 'basics', label: 'База' },
  { id: 'tactics', label: 'Тактика' },
  { id: 'strategy', label: 'Стратегия' },
  { id: 'endgame', label: 'Эндшпиль' },
];

export const LessonsPage: React.FC<LessonsPageProps> = ({
  prefs,
  trainingProfile,
  onUpdateProfile,
}) => {
  const [lessons, setLessons] = useState<LessonItem[]>([]);
  const [track, setTrack] = useState<LessonTrack>('basics');
  const [selectedId, setSelectedId] = useState<string>('les_01_activity');
  const [stepIdx, setStepIdx] = useState(0);

  // Interactive step state
  const [fen, setFen] = useState('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const [lastMove, setLastMove] = useState<{ from: Square; to: Square } | undefined>(undefined);
  const [quizState, setQuizState] = useState<'idle' | 'wrong' | 'passed'>('idle');
  const [showHint, setShowHint] = useState(false);
  const hangingCheck = useHangingCheck(fen);
  const detailsAsideRef = useRef<HTMLElement>(null);

  useEffect(() => {
    let cancelled = false;
    loadLessonsLibrary().then((list) => {
      if (!cancelled) setLessons(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const trackLessons = useMemo(
    () => lessons.filter((l) => l.track === track),
    [lessons, track]
  );

  const activeLesson = useMemo(
    () => lessons.find((l) => l.id === selectedId) ?? trackLessons[0] ?? lessons[0] ?? null,
    [lessons, trackLessons, selectedId]
  );

  const activeStep = activeLesson?.steps[stepIdx] ?? null;

  const completedSet = useMemo(
    () => new Set(trainingProfile.completedLessonIds),
    [trainingProfile.completedLessonIds]
  );

  useEffect(() => {
    setStepIdx(0);
  }, [activeLesson?.id]);

  useEffect(() => {
    if (!activeStep) return;
    setFen(activeStep.fen);
    setLastMove(undefined);
    setQuizState('idle');
    setShowHint(false);
    hangingCheck.reset();
  }, [activeStep?.id, activeStep?.fen]);

  const markLessonCompleted = (id: string) => {
    const nextIds = completedSet.has(id)
      ? trainingProfile.completedLessonIds
      : [...trainingProfile.completedLessonIds, id];
    const updated = recordDailyActivity(
      {
        ...trainingProfile,
        completedLessonIds: nextIds,
      },
      'lessons'
    );
    onUpdateProfile(updated);
  };

  const handleStepMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (!activeLesson || !activeStep?.quiz || quizState === 'passed') return;
    const c = new Chess(fen);
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!mv) return;

    const uci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
    const accepted = activeStep.quiz.expectedUci.includes(uci) || c.isCheckmate();

    if (accepted) {
      setFen(c.fen());
      setLastMove({ from, to });
      setQuizState('passed');
      setShowHint(false);
      playChessSound('success', prefs.overlays.soundEnabled);
      if (stepIdx >= activeLesson.steps.length - 1) {
        markLessonCompleted(activeLesson.id);
      }
    } else {
      setQuizState('wrong');
      playChessSound('blunder', prefs.overlays.soundEnabled);
    }
  };

  const arrows = useMemo<BoardArrow[]>(() => {
    if (!activeStep) return [];
    const list: BoardArrow[] = [...(activeStep.arrows ?? [])];
    if (showHint && activeStep.quiz?.expectedUci[0] && activeStep.quiz.expectedUci[0].length >= 4) {
      const u = activeStep.quiz.expectedUci[0];
      list.push({ from: u.slice(0, 2) as Square, to: u.slice(2, 4) as Square, kind: 'best' });
    }
    return list;
  }, [activeStep, showHint]);

  const goNextStepOrLesson = () => {
    if (!activeLesson) return;
    if (stepIdx + 1 < activeLesson.steps.length) {
      setStepIdx((i) => i + 1);
      return;
    }
    markLessonCompleted(activeLesson.id);
    const idx = lessons.findIndex((l) => l.id === activeLesson.id);
    const next = lessons[idx + 1];
    if (next) {
      setTrack(next.track);
      setSelectedId(next.id);
    }
  };

  const canAdvance = !activeStep?.quiz || quizState === 'passed';

  return (
    <div className="mx-auto grid min-h-0 w-full max-w-[1520px] flex-1 grid-cols-1 items-start gap-4 px-2.5 py-2.5 sm:gap-5 sm:p-4 lg:grid-cols-[296px_minmax(0,1fr)_364px] lg:p-5">
      {/* LEFT: 4 Curriculum Tracks & 24 Lessons */}
      <aside className="cf-card order-3 flex max-h-[320px] min-w-0 flex-col overflow-hidden lg:order-1 lg:h-[676px] lg:max-h-none">
        <div className="space-y-3 border-b border-[var(--border-subtle)] p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Курс обучения ({lessons.length})
            </span>
            <span className="font-mono text-[11px] font-bold text-[var(--accent-emerald)]">
              {completedSet.size}/{lessons.length}
            </span>
          </div>

          <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
            <div
              className="h-full bg-[var(--accent-emerald)] transition-all duration-300"
              style={{
                width: `${(completedSet.size / Math.max(1, lessons.length)) * 100}%`,
              }}
            />
          </div>

          <div className="grid grid-cols-4 gap-1 rounded-xl bg-[var(--bg-elevated)] p-1">
            {TRACKS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTrack(t.id);
                  const first = lessons.find((l) => l.track === t.id);
                  if (first) setSelectedId(first.id);
                }}
                className={`truncate rounded-lg px-1 py-1.5 text-[11px] font-semibold transition ${
                  track === t.id
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="cf-scroll flex-1 space-y-1.5 p-2.5">
          {trackLessons.map((les) => {
            const active = activeLesson?.id === les.id;
            const done = completedSet.has(les.id);
            return (
              <button
                key={les.id}
                type="button"
                onClick={() => setSelectedId(les.id)}
                className={`flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition ${
                  active
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                    : 'border-transparent hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <span
                  className={`cf-num mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold ${
                    done
                      ? 'bg-[var(--accent-emerald-soft)] text-[var(--accent-emerald)]'
                      : active
                        ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                  }`}
                >
                  {done ? '✓' : les.order}
                </span>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold">{les.title}</div>
                  <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                    {les.levelElo} Elo · {les.durationMin} мин
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* CENTER: Interactive Lesson Board */}
      <section className="cf-mobile-stage order-1 flex min-w-0 flex-col items-center justify-start lg:order-2">
        <div className="flex w-full min-w-0 max-w-[min(100%,620px)] flex-1 flex-col space-y-2.5">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="min-w-0">
              <div className="font-display truncate text-base font-semibold">
                {activeLesson ? `${activeLesson.order}. ${activeLesson.title}` : 'Уроки'}
              </div>
              {activeStep && (
                <div className="truncate text-[11px] text-[var(--text-muted)]">{activeStep.title}</div>
              )}
            </div>
            {activeLesson && (
              <div className="flex shrink-0 items-center gap-1.5">
                {activeLesson.steps.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setStepIdx(idx)}
                    className={`h-2.5 rounded-full transition-all ${
                      idx === stepIdx
                        ? 'w-6 bg-[var(--accent-primary)]'
                        : idx < stepIdx
                          ? 'w-2.5 bg-[var(--accent-emerald)]'
                          : 'w-2.5 bg-[var(--border-strong)]'
                    }`}
                    aria-label={`Шаг ${idx + 1}`}
                  />
                ))}
              </div>
            )}
          </div>

          <InteractiveBoard
            fen={fen}
            orientation={activeStep?.orientation ?? 'w'}
            interactive={Boolean(activeStep?.quiz) && quizState !== 'passed'}
            keepAwake={Boolean(activeStep)}
            lastMove={lastMove}
            arrows={arrows}
            circles={activeStep?.circles ?? []}
            overlays={{
              ...prefs.overlays,
              showControlHeatmap: false,
              showHangingPieces: hangingCheck.active,
            }}
            onMove={handleStepMove}
          />

          {/* Balanced grid controls on mobile, single row on desktop */}
          {activeStep?.quiz ? (
            <div className="space-y-1.5 lg:flex lg:items-center lg:justify-between lg:gap-2 lg:space-y-0">
              <div className="grid grid-cols-3 gap-1.5 lg:contents">
                <button
                  type="button"
                  aria-pressed={hangingCheck.active}
                  onClick={hangingCheck.toggle}
                  title="Проверить фигуры под угрозой (подсказка на текущую позицию)"
                  className={`cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5 ${hangingCheck.active ? 'cf-chip-active' : ''}`}
                >
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{hangingCheck.buttonLabel}</span>
                </button>
                <button
                  type="button"
                  disabled={quizState === 'passed'}
                  onClick={() => setShowHint(true)}
                  className="cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5"
                >
                  <Lightbulb className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Подсказка</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFen(activeStep.fen);
                    setLastMove(undefined);
                    setQuizState('idle');
                    setShowHint(false);
                    hangingCheck.reset();
                  }}
                  className={`cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5 ${
                    quizState === 'wrong' ? 'cf-btn-primary' : ''
                  }`}
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Сброс</span>
                </button>
              </div>
              <div className="grid grid-cols-[1fr_1.5fr] gap-1.5 lg:ml-auto lg:flex lg:items-center">
                <button
                  type="button"
                  disabled={stepIdx <= 0}
                  onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                  className="cf-btn gap-1 whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5"
                >
                  <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Назад</span>
                </button>
                <button
                  type="button"
                  disabled={!canAdvance}
                  onClick={goNextStepOrLesson}
                  className={`cf-btn gap-1 whitespace-nowrap px-3 py-1.5 text-xs ${
                    quizState === 'wrong' ? '' : 'cf-btn-primary'
                  }`}
                >
                  <span className="truncate">
                    {activeLesson && stepIdx + 1 < activeLesson.steps.length
                      ? 'К практике'
                      : 'Следующий урок'}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-[1fr_1fr_1.4fr] gap-1.5 lg:flex lg:items-center lg:justify-between">
              <div className="contents lg:flex lg:items-center lg:gap-1.5">
                <button
                  type="button"
                  disabled={stepIdx <= 0}
                  onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
                  className="cf-btn gap-1 whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5"
                >
                  <ArrowLeft className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Назад</span>
                </button>
                <button
                  type="button"
                  aria-pressed={hangingCheck.active}
                  onClick={hangingCheck.toggle}
                  title="Проверить фигуры под угрозой (подсказка на текущую позицию)"
                  className={`cf-btn gap-1 whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5 ${hangingCheck.active ? 'cf-chip-active' : ''}`}
                >
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{hangingCheck.buttonLabel}</span>
                </button>
              </div>
              <button
                type="button"
                disabled={!canAdvance}
                onClick={goNextStepOrLesson}
                className="cf-btn cf-btn-primary gap-1 whitespace-nowrap px-3 py-1.5 text-xs lg:ml-auto"
              >
                <span className="truncate">
                  {activeLesson && stepIdx + 1 < activeLesson.steps.length
                    ? 'К практике'
                    : 'Следующий урок'}
                </span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </button>
            </div>
          )}

          {/* Mobile compact lesson prompt / error / passed status on first screen */}
          {activeStep && (
            <div className="lg:hidden">
              {quizState === 'wrong' ? (
                <div className="rounded-xl border border-[var(--accent-crimson)] bg-[var(--accent-crimson-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
                  Не совсем тот ход — попробуйте снова, нажмите «Сброс» или «Подсказка».
                </div>
              ) : quizState === 'passed' ? (
                <div className="rounded-xl border border-[var(--accent-emerald)] bg-[var(--accent-emerald-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-emerald)]">
                  Верно! Переходите к следующему шагу.
                </div>
              ) : showHint && activeStep.quiz ? (
                <div className="rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
                  <strong>Подсказка:</strong> {activeStep.quiz.hint}
                </div>
              ) : activeStep.quiz ? (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                  <strong className="text-[var(--text-primary)]">Задание:</strong> {activeStep.quiz.prompt}
                </div>
              ) : null}
            </div>
          )}

          <button
            type="button"
            onClick={() =>
              detailsAsideRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            className="mt-auto flex w-full items-center justify-center gap-1 pt-1 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)] lg:hidden"
          >
            <span>Теория шага и курс уроков</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {/* RIGHT: Step Explanation & Interactive Quiz Prompt */}
      <aside
        ref={detailsAsideRef}
        className="cf-card order-2 flex min-w-0 scroll-mt-14 flex-col gap-4 p-4 lg:order-3 lg:h-[676px] lg:overflow-y-auto"
      >
        {activeLesson && activeStep && (
          <>
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
                <GraduationCap className="h-4 w-4" />
                Шаг {stepIdx + 1} из {activeLesson.steps.length}
              </div>
              <span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                {activeLesson.levelElo} Elo
              </span>
            </div>

            <div className="space-y-2">
              <h2 className="font-display text-lg font-semibold leading-snug">{activeStep.title}</h2>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{activeStep.text}</p>
            </div>

            {activeStep.quiz ? (
              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                <div className="cf-elevated space-y-1.5 p-3.5">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--accent-primary)]">
                    <GraduationCap className="h-3.5 w-3.5" /> Практическое задание
                  </div>
                  <p className="text-xs font-medium leading-relaxed text-[var(--text-primary)]">
                    {activeStep.quiz.prompt}
                  </p>
                </div>

                {showHint && quizState !== 'passed' && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
                    <strong>Подсказка:</strong> {activeStep.quiz.hint}
                  </div>
                )}

                {quizState === 'wrong' && (
                  <div className="flex items-start gap-2 rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-300">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>Не совсем тот ход. Подумайте ещё или нажмите «Подсказка».</span>
                  </div>
                )}

                {quizState === 'passed' && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-xs text-emerald-300">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    <div className="space-y-1">
                      <div className="font-bold">
                        Верно ({formatSan(activeStep.quiz.expectedSan, prefs.notation, activeStep.orientation ?? 'w')})!
                      </div>
                      <p className="leading-relaxed text-emerald-200">{activeStep.quiz.successText}</p>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="cf-elevated p-3.5 text-xs leading-relaxed text-[var(--text-muted)]">
                Изучите стрелки и ключевые поля на доске, затем нажмите <strong>«К практике»</strong>, чтобы закрепить приём собственным ходом.
              </div>
            )}

            <div className="mt-auto border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)]">
              Тема урока: {activeLesson.subtitle}
            </div>
          </>
        )}
      </aside>
    </div>
  );
};
