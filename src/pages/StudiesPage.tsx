import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Lightbulb,
  LineChart,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Swords,
  Wand2,
} from 'lucide-react';
import type { BoardArrow, GameRecord, PieceSymbol, Square, UserPreferences } from '../types/chess';
import type { StudyCategory, StudyItem, TrainingProfile } from '../types/training';
import { createEmptyGame } from '../chess/pgnParser';
import { stockfish } from '../engine/stockfishClient';
import { loadStudiesLibrary } from '../storage/contentLoader';
import { recordDailyActivity } from '../training/dailyQuest';
import { playChessSound } from '../utils/sound';
import { useHangingCheck } from '../utils/useHangingCheck';
import { EvalBar } from '../components/EvalBar';
import { InteractiveBoard } from '../components/InteractiveBoard';

interface StudiesPageProps {
  prefs: UserPreferences;
  trainingProfile: TrainingProfile;
  onUpdateProfile: (next: TrainingProfile) => void;
  onOpenInAnalyzer: (game: GameRecord) => void;
}

const CATEGORY_LABELS: Record<'all' | StudyCategory, string> = {
  all: 'Все',
  classic: 'Классика',
  pawn: 'Пешечные',
  rook: 'Ладейные',
  minor: 'Фигуры',
  draw: 'Ничья',
};

export const StudiesPage: React.FC<StudiesPageProps> = ({
  prefs,
  trainingProfile,
  onUpdateProfile,
  onOpenInAnalyzer,
}) => {
  const [studies, setStudies] = useState<StudyItem[]>([]);
  const [category, setCategory] = useState<'all' | StudyCategory>('all');
  const [selectedId, setSelectedId] = useState<string>('st_reti_1921');
  const [mode, setMode] = useState<'idea' | 'playout'>('idea');

  // Solving state
  const [fen, setFen] = useState('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const [stepIdx, setStepIdx] = useState(0);
  const [lastMove, setLastMove] = useState<{ from: Square; to: Square } | undefined>(undefined);
  const [hintTier, setHintTier] = useState<0 | 1 | 2 | 3>(0);
  const [status, setStatus] = useState<'solving' | 'wrong' | 'solved'>('solving');
  const [playoutBusy, setPlayoutBusy] = useState(false);
  const [playoutEval, setPlayoutEval] = useState<{ cp?: number; mate?: number }>({});
  const [playoutEnd, setPlayoutEnd] = useState<string | null>(null);
  const hangingCheck = useHangingCheck(fen);
  const abortRef = useRef<AbortController | null>(null);
  const replyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detailsAsideRef = useRef<HTMLElement>(null);

  const clearReplyTimer = () => {
    if (replyTimerRef.current) {
      clearTimeout(replyTimerRef.current);
      replyTimerRef.current = null;
    }
  };

  useEffect(() => {
    let cancelled = false;
    loadStudiesLibrary().then((list) => {
      if (!cancelled) setStudies(list);
    });
    return () => {
      cancelled = true;
      abortRef.current?.abort();
      clearReplyTimer();
    };
  }, []);

  const filtered = useMemo(() => {
    if (category === 'all') return studies;
    return studies.filter((s) => s.category === category);
  }, [studies, category]);

  const activeStudy = useMemo(
    () => studies.find((s) => s.id === selectedId) ?? filtered[0] ?? studies[0] ?? null,
    [studies, filtered, selectedId]
  );

  const completedSet = useMemo(
    () => new Set(trainingProfile.completedStudyIds),
    [trainingProfile.completedStudyIds]
  );

  const resetStudy = (st: StudyItem | null, nextMode: 'idea' | 'playout' = 'idea') => {
    abortRef.current?.abort();
    clearReplyTimer();
    setPlayoutBusy(false);
    setPlayoutEnd(null);
    setPlayoutEval({});
    setMode(nextMode);
    setStepIdx(0);
    setLastMove(undefined);
    setHintTier(0);
    hangingCheck.reset();
    setStatus('solving');
    if (st) setFen(st.fen);
  };

  useEffect(() => {
    if (activeStudy) resetStudy(activeStudy, 'idea');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStudy?.id]);

  const markStudyCompleted = (id: string) => {
    const nextIds = completedSet.has(id)
      ? trainingProfile.completedStudyIds
      : [...trainingProfile.completedStudyIds, id];
    const updated = recordDailyActivity(
      {
        ...trainingProfile,
        completedStudyIds: nextIds,
      },
      'studies'
    );
    onUpdateProfile(updated);
  };

  const handleIdeaMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (!activeStudy || status === 'solved') return;
    const c = new Chess(fen);
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!mv) return;

    const uci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
    const expected = activeStudy.solutionUci[stepIdx];
    const isOk = uci === expected || c.isCheckmate() || (activeStudy.goal === 'draw' && c.isStalemate());

    if (isOk) {
      setFen(c.fen());
      setLastMove({ from, to });
      setHintTier(0);
      const nextStep = stepIdx + 1;
      if (
        c.isGameOver() ||
        nextStep >= activeStudy.solutionUci.length
      ) {
        setStatus('solved');
        markStudyCompleted(activeStudy.id);
        playChessSound('success', prefs.overlays.soundEnabled);
      } else {
        playChessSound(mv.captured ? 'capture' : 'move', prefs.overlays.soundEnabled);
        setStatus('solving');
        const replyUci = activeStudy.solutionUci[nextStep];
        const studyId = activeStudy.id;
        const solutionLen = activeStudy.solutionUci.length;
        clearReplyTimer();
        replyTimerRef.current = setTimeout(() => {
          replyTimerRef.current = null;
          try {
            const after = new Chess(c.fen());
            const rMv = after.move({
              from: replyUci.slice(0, 2),
              to: replyUci.slice(2, 4),
              promotion: replyUci[4],
            });
            if (rMv) {
              setFen(after.fen());
              setLastMove({ from: rMv.from as Square, to: rMv.to as Square });
              const afterIdx = nextStep + 1;
              setStepIdx(afterIdx);
              if (after.isGameOver() || afterIdx >= solutionLen) {
                setStatus('solved');
                markStudyCompleted(studyId);
                playChessSound('success', prefs.overlays.soundEnabled);
              } else {
                playChessSound(rMv.captured ? 'capture' : 'move', prefs.overlays.soundEnabled);
              }
            }
          } catch {
            // ignore
          }
        }, 320);
      }
    } else {
      setStatus('wrong');
      playChessSound('blunder', prefs.overlays.soundEnabled);
    }
  };

  const handlePlayoutMove = async (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (!activeStudy || playoutBusy || playoutEnd) return;
    const c = new Chess(fen);
    if (c.turn() !== activeStudy.sideToMove) return;
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!mv) return;

    const afterUserFen = c.fen();
    setFen(afterUserFen);
    setLastMove({ from, to });
    playChessSound(mv.captured ? 'capture' : 'move', prefs.overlays.soundEnabled);

    if (c.isGameOver()) {
      if (c.isCheckmate()) {
        setPlayoutEnd('Мат — блестящая реализация!');
        markStudyCompleted(activeStudy.id);
      } else {
        setPlayoutEnd(activeStudy.goal === 'draw' ? 'Ничья достигнута!' : 'Партия завершилась вничью.');
        if (activeStudy.goal === 'draw') markStudyCompleted(activeStudy.id);
      }
      return;
    }

    // Stockfish 19 plays strongest defense!
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setPlayoutBusy(true);
    try {
      const res = await stockfish.analyzePosition(afterUserFen, {
        depth: 12,
        multiPv: 1,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      if (res.lines[0]) {
        setPlayoutEval({ cp: res.lines[0].scoreCp, mate: res.lines[0].scoreMate });
      }
      const bm = res.bestMoveUci ?? res.lines[0]?.pvUci[0];
      if (bm && bm.length >= 4) {
        const afterBot = new Chess(afterUserFen);
        const rMv = afterBot.move({
          from: bm.slice(0, 2),
          to: bm.slice(2, 4),
          promotion: bm[4],
        });
        if (rMv) {
          setFen(afterBot.fen());
          setLastMove({ from: rMv.from as Square, to: rMv.to as Square });
          playChessSound(rMv.captured ? 'capture' : 'move', prefs.overlays.soundEnabled);
          if (afterBot.isGameOver()) {
            setPlayoutEnd(
              afterBot.isCheckmate()
                ? 'Stockfish поставил мат — попробуйте снова.'
                : activeStudy.goal === 'draw'
                  ? 'Ничья удержана против Stockfish!'
                  : 'Ничья — попробуйте найти более точный путь к победе.'
            );
            if (!afterBot.isCheckmate() && activeStudy.goal === 'draw') {
              markStudyCompleted(activeStudy.id);
            }
          }
        }
      }
    } catch {
      if (!ctrl.signal.aborted) {
        setPlayoutEnd('Движок временно недоступен — попробуйте повторить ход.');
      }
    } finally {
      if (!ctrl.signal.aborted) setPlayoutBusy(false);
    }
  };

  const arrows = useMemo<BoardArrow[]>(() => {
    if (mode !== 'idea' || hintTier < 3 || !activeStudy) return [];
    const expected = activeStudy.solutionUci[stepIdx];
    if (!expected || expected.length < 4) return [];
    return [
      {
        from: expected.slice(0, 2) as Square,
        to: expected.slice(2, 4) as Square,
        kind: 'best',
      },
    ];
  }, [mode, hintTier, activeStudy, stepIdx]);

  const goNextStudy = () => {
    if (!activeStudy || filtered.length === 0) return;
    const idx = filtered.findIndex((s) => s.id === activeStudy.id);
    const next = filtered[(idx + 1) % filtered.length];
    if (next) setSelectedId(next.id);
  };

  return (
    <div className="mx-auto grid min-h-0 w-full max-w-[1520px] flex-1 grid-cols-1 items-start gap-4 px-2.5 py-2.5 sm:gap-5 sm:p-4 lg:grid-cols-[296px_minmax(0,1fr)_364px] lg:p-5">
      {/* LEFT: 48 Studies Catalog */}
      <aside className="cf-card order-3 flex max-h-[320px] min-w-0 flex-col overflow-hidden lg:order-1 lg:h-[676px] lg:max-h-none">
        <div className="space-y-2.5 border-b border-[var(--border-subtle)] p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Этюды ({studies.length})
            </span>
            <span className="font-mono text-[11px] font-semibold text-[var(--accent-emerald)]">
              {completedSet.size}/{studies.length}
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {(Object.keys(CATEGORY_LABELS) as Array<'all' | StudyCategory>).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`cf-btn px-2 py-1 text-[11px] ${category === cat ? 'cf-chip-active' : ''}`}
              >
                {CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        </div>

        <div className="cf-scroll flex-1 space-y-1.5 p-2.5">
          {filtered.map((st) => {
            const active = activeStudy?.id === st.id;
            const done = completedSet.has(st.id);
            return (
              <button
                key={st.id}
                type="button"
                onClick={() => setSelectedId(st.id)}
                className={`flex w-full items-start justify-between gap-2 rounded-xl border p-2.5 text-left transition ${
                  active
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                    : 'border-transparent hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    {done && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                    <span className="truncate text-xs font-semibold">{st.title}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[10px] text-[var(--text-muted)]">
                    <span className={st.goal === 'win' ? 'text-emerald-400' : 'text-sky-400'}>
                      {st.goal === 'win' ? 'Победа' : 'Ничья'}
                    </span>
                    <span>{'★'.repeat(st.difficulty)}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* CENTER: Study Board + Mode Switch */}
      <section className="cf-mobile-stage order-1 flex min-w-0 flex-col items-center justify-start lg:order-2">
        <div className="flex w-full min-w-0 max-w-[min(100%,636px)] flex-1 flex-col space-y-2.5">
          <div className={`flex flex-wrap items-center justify-between gap-2 px-1 ${mode === 'playout' ? 'pl-6 lg:pl-9' : ''}`}>
            <div className="min-w-0">
              <div className="font-display truncate text-base font-semibold">{activeStudy?.title ?? 'Этюды'}</div>
              {activeStudy && (
                <div className="truncate text-[11px] text-[var(--text-muted)]">
                  {activeStudy.author} — Ход {activeStudy.sideToMove === 'w' ? 'белых' : 'чёрных'} (
                  {activeStudy.goal === 'win' ? 'выигрыш' : 'ничья'})
                </div>
              )}
            </div>
            <div className="flex shrink-0 gap-1 rounded-xl bg-[var(--bg-elevated)] p-1">
              <button
                type="button"
                onClick={() => activeStudy && resetStudy(activeStudy, 'idea')}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  mode === 'idea'
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                Поиск идеи
              </button>
              <button
                type="button"
                onClick={() => activeStudy && resetStudy(activeStudy, 'playout')}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  mode === 'playout'
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                Доиграть vs SF
              </button>
            </div>
          </div>

          <div className="flex items-stretch gap-2">
            {mode === 'playout' && (
              <EvalBar
                evalCp={playoutEval.cp}
                evalMate={playoutEval.mate}
                orientation={activeStudy?.sideToMove ?? 'w'}
              />
            )}
            <div className="min-w-0 flex-1">
              <InteractiveBoard
                fen={fen}
                orientation={activeStudy?.sideToMove ?? 'w'}
                interactive={mode === 'idea' ? status !== 'solved' : !playoutBusy && !playoutEnd}
                keepAwake={Boolean(activeStudy) && !playoutEnd}
                lastMove={lastMove}
                arrows={arrows}
                overlays={{
                  ...prefs.overlays,
                  showControlHeatmap: false,
                  showHangingPieces: hangingCheck.active,
                }}
                onMove={mode === 'idea' ? handleIdeaMove : handlePlayoutMove}
              />
            </div>
          </div>

          {/* Balanced 2-row grid on mobile, clean single row on desktop */}
          <div className={`space-y-1.5 lg:flex lg:items-center lg:justify-between lg:gap-2 lg:space-y-0 ${mode === 'playout' ? 'lg:pl-9' : ''}`}>
            <div className={`grid gap-1.5 lg:contents ${mode === 'idea' ? 'grid-cols-3' : 'grid-cols-2'}`}>
              {mode === 'idea' && (
                <button
                  type="button"
                  disabled={!activeStudy || status === 'solved' || hintTier >= 3}
                  onClick={() => setHintTier((h) => Math.min(3, h + 1) as 0 | 1 | 2 | 3)}
                  className="cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5"
                >
                  <Lightbulb className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Подсказка {hintTier}/3</span>
                </button>
              )}
              <button
                type="button"
                aria-pressed={hangingCheck.active}
                disabled={!activeStudy || (mode === 'idea' ? status === 'solved' : Boolean(playoutEnd))}
                onClick={hangingCheck.toggle}
                title="Проверить фигуры под угрозой (подсказка на текущий ход)"
                className={`cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5 ${hangingCheck.active ? 'cf-chip-active' : ''}`}
              >
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{hangingCheck.buttonLabel}</span>
              </button>
              <button
                type="button"
                onClick={() => activeStudy && resetStudy(activeStudy, mode)}
                className={`cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5 ${
                  status === 'wrong' ? 'cf-btn-primary' : ''
                }`}
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Сброс</span>
              </button>
            </div>

            <div className="grid grid-cols-[1fr_1.4fr] gap-1.5 lg:ml-auto lg:flex lg:items-center">
              <button
                type="button"
                disabled={!activeStudy}
                onClick={() =>
                  activeStudy && onOpenInAnalyzer(createEmptyGame(fen, activeStudy.title))
                }
                className="cf-btn gap-1 whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5"
              >
                <LineChart className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">В Анализ</span>
              </button>
              <button
                type="button"
                onClick={goNextStudy}
                className={`cf-btn gap-1 whitespace-nowrap px-3 py-1.5 text-xs ${
                  status === 'wrong' ? '' : 'cf-btn-primary'
                }`}
              >
                <span className="truncate">Следующий</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0" />
              </button>
            </div>
          </div>

          {/* Mobile compact status / error / hint banner directly on first screen */}
          {activeStudy && (
            <div className="lg:hidden">
              {mode === 'idea' && status === 'wrong' && (
                <div className="rounded-xl border border-[var(--accent-crimson)] bg-[var(--accent-crimson-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
                  Неточный ход — попробуйте снова, нажмите «Сброс» или откройте подсказку.
                </div>
              )}
              {mode === 'idea' && status === 'solved' && (
                <div className="rounded-xl border border-[var(--accent-emerald)] bg-[var(--accent-emerald-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
                  <strong>Этюд решён!</strong> {activeStudy.ideaExplanation}
                </div>
              )}
              {mode === 'idea' && status === 'solving' && hintTier >= 1 && (
                <div className="rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
                  <strong>Подсказка {hintTier}/3:</strong>{' '}
                  {hintTier === 1
                    ? activeStudy.hint1
                    : hintTier === 2
                      ? activeStudy.hint2
                      : 'Зелёная стрелка указывает точный ход.'}
                </div>
              )}
              {mode === 'playout' && playoutEnd && (
                <div className="rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)]">
                  {playoutEnd}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() =>
              detailsAsideRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            className="mt-auto flex w-full items-center justify-center gap-1 pt-1 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)] lg:hidden"
          >
            <span>Разбор идеи и каталог этюдов</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {/* RIGHT: 3-Tier Hints, Idea Explanation & Playout Controls */}
      <aside
        ref={detailsAsideRef}
        className="cf-card order-2 flex min-w-0 scroll-mt-14 flex-col gap-4 p-4 lg:order-3 lg:h-[676px] lg:overflow-y-auto"
      >
        {activeStudy && (
          <>
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <Wand2 className="h-4 w-4 text-[var(--accent-primary)]" />
                {mode === 'idea' ? 'Разбор этюда' : 'Реализация против SF'}
              </div>
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                  activeStudy.goal === 'win'
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-sky-500/15 text-sky-400'
                }`}
              >
                {activeStudy.goal === 'win' ? 'Цель: Победа' : 'Цель: Ничья'}
              </span>
            </div>

            {mode === 'idea' ? (
              <div className="space-y-3">
                {status === 'solved' && (
                  <div className="space-y-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-xs">
                    <div className="flex items-center gap-2 font-bold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" /> Этюд решён!
                    </div>
                    <p className="leading-relaxed text-[var(--text-primary)]">
                      {activeStudy.ideaExplanation}
                    </p>
                  </div>
                )}

                {status === 'wrong' && (
                  <div className="rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-300">
                    Неточный ход. В этюдах важен каждый темп — попробуйте снова или откройте подсказку.
                  </div>
                )}

                {status !== 'solved' && hintTier === 0 && (
                  <div className="cf-elevated p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Найдите точную последовательность ходов для{' '}
                    <strong>{activeStudy.goal === 'win' ? 'победы' : 'спасения ничьей'}</strong>. Доступно 3 уровня подсказок: идея → ключевая фигура → стрелка хода.
                  </div>
                )}

                {hintTier >= 1 && status !== 'solved' && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
                    <strong className="block text-[11px] uppercase text-amber-400">Подсказка 1 · Идея</strong>
                    {activeStudy.hint1}
                  </div>
                )}

                {hintTier >= 2 && status !== 'solved' && (
                  <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs leading-relaxed text-sky-200">
                    <strong className="block text-[11px] uppercase text-sky-400">Подсказка 2 · Ключ</strong>
                    {activeStudy.hint2}
                  </div>
                )}

                {hintTier >= 3 && status !== 'solved' && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300">
                    Подсказка 3: зелёной стрелкой показан точный ход на доске.
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {activeStudy.tags.map((t) => (
                    <span
                      key={t}
                      className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                    >
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="cf-elevated flex items-center justify-between p-3 text-xs">
                  <span className="flex items-center gap-2 font-medium">
                    <Cpu className="h-4 w-4 text-[var(--accent-primary)]" />
                    {playoutBusy ? 'Stockfish ищет защиту...' : 'Режим живого доигрывания'}
                  </span>
                  {playoutBusy && <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />}
                </div>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  Stockfish 19 защищается на максимуме (d12). Ваша задача — довести этюд до{' '}
                  <strong>{activeStudy.goal === 'win' ? 'мата или решающего перевеса' : 'ничьей/пата'}</strong>.
                </p>
                {playoutEnd && (
                  <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-xs font-semibold text-emerald-300">
                    {playoutEnd}
                  </div>
                )}
              </div>
            )}

            {mode === 'idea' && (
              <button
                type="button"
                onClick={() => resetStudy(activeStudy, 'playout')}
                className="cf-btn mt-auto w-full text-xs"
              >
                <Swords className="h-3.5 w-3.5" /> Доиграть позицию против Stockfish 19
              </button>
            )}
          </>
        )}
      </aside>
    </div>
  );
};
