import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Crosshair,
  Eye,
  Flame,
  Lightbulb,
  LineChart,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  Trophy,
  XCircle,
} from 'lucide-react';
import type { BoardArrow, Color, GameRecord, PieceSymbol, Square, UserPreferences } from '../types/chess';
import {
  TACTIC_THEME_RU,
  type SrsCard,
  type TacticPuzzle,
  type TrainingProfile,
  type WoodpeckerSet,
} from '../types/training';
import { createEmptyGame } from '../chess/pgnParser';
import { loadPuzzlesLibrary } from '../storage/contentLoader';
import { recordDailyActivity, XP_REWARDS } from '../training/dailyQuest';
import { pickAdaptivePuzzle, updatePuzzleRating } from '../training/rating';
import { createSrsCard, formatIntervalRu, getDueCards, reviewSrsCard } from '../training/srs';
import {
  createWoodpeckerSet,
  formatDurationRu,
  recordWoodpeckerAttempt,
  startNextWoodpeckerCycle,
} from '../training/woodpecker';
import { playChessSound } from '../utils/sound';
import { useHangingCheck } from '../utils/useHangingCheck';
import { BottomSheet } from '../components/BottomSheet';
import { InteractiveBoard } from '../components/InteractiveBoard';
import { ModalDialog } from '../components/ModalDialog';

interface TacticsPageProps {
  prefs: UserPreferences;
  trainingProfile: TrainingProfile;
  srsCards: SrsCard[];
  woodpeckerSets: WoodpeckerSet[];
  onUpdateProfile: (next: TrainingProfile) => void;
  onSaveSrsCard: (card: SrsCard) => void;
  onSaveWoodpecker: (set: WoodpeckerSet) => void;
  onDeleteWoodpecker: (id: string) => void;
  onOpenInAnalyzer: (game: GameRecord) => void;
}

type TacticsMode = 'adaptive' | 'mistakes' | 'woodpecker';

const SESSION_ROUND_SIZE = 10;

export const TacticsPage: React.FC<TacticsPageProps> = ({
  prefs,
  trainingProfile,
  srsCards,
  woodpeckerSets,
  onUpdateProfile,
  onSaveSrsCard,
  onSaveWoodpecker,
  onDeleteWoodpecker,
  onOpenInAnalyzer,
}) => {
  const [library, setLibrary] = useState<TacticPuzzle[]>([]);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<TacticsMode>('adaptive');
  const [themeFilter, setThemeFilter] = useState<string>('all');
  const [activeWpId, setActiveWpId] = useState<string | null>(null);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);

  // Session progress & combo pop trigger
  const [sessionDone, setSessionDone] = useState(0);
  const [comboPopKey, setComboPopKey] = useState(0);

  // Create Woodpecker Modal
  const [wpModalOpen, setWpModalOpen] = useState(false);
  const [wpName, setWpName] = useState('Тактический сет (12 задач)');
  const [wpSize, setWpSize] = useState(12);
  const [wpTheme, setWpTheme] = useState('all');
  const [wpSource, setWpSource] = useState<'builtin' | 'pgn_blunder'>('builtin');

  // Active puzzle state
  const [currentPuzzle, setCurrentPuzzle] = useState<TacticPuzzle | null>(null);
  const [fen, setFen] = useState('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  const [orientation, setOrientation] = useState<Color>('w');
  const [moveIndex, setMoveIndex] = useState(0);
  const [lastMove, setLastMove] = useState<{ from: Square; to: Square } | undefined>(undefined);
  const [status, setStatus] = useState<'setup' | 'solving' | 'wrong' | 'solved' | 'revealed'>('solving');
  const [hadMistake, setHadMistake] = useState(false);
  const [hintShown, setHintShown] = useState(false);
  const [lastDelta, setLastDelta] = useState<number | null>(null);
  const hangingCheck = useHangingCheck(fen);
  const puzzleStartRef = useRef<number>(Date.now());
  const moveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outcomeRecordedRef = useRef<boolean>(false);
  const detailsRef = useRef<HTMLElement>(null);

  const clearMoveTimer = () => {
    if (moveTimerRef.current) {
      clearTimeout(moveTimerRef.current);
      moveTimerRef.current = null;
    }
  };

  useEffect(() => {
    let cancelled = false;
    loadPuzzlesLibrary().then((list) => {
      if (cancelled) return;
      setLibrary(list);
      setLoading(false);
    });
    return () => {
      cancelled = true;
      clearMoveTimer();
    };
  }, []);

  const allPuzzles = useMemo(
    () => [...trainingProfile.customPuzzles, ...library],
    [trainingProfile.customPuzzles, library]
  );

  const puzzleById = useMemo(
    () => new Map(allPuzzles.map((p) => [p.id, p])),
    [allPuzzles]
  );

  const dueMistakes = useMemo(
    () => getDueCards(srsCards, 'tactic_mistake'),
    [srsCards]
  );

  const activeWpSet = useMemo(
    () => woodpeckerSets.find((w) => w.id === activeWpId) ?? woodpeckerSets[0] ?? null,
    [woodpeckerSets, activeWpId]
  );

  const themeCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of allPuzzles) {
      for (const t of p.themes) map.set(t, (map.get(t) ?? 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [allPuzzles]);

  const loadPuzzle = (p: TacticPuzzle | null, isReplay = false) => {
    clearMoveTimer();
    if (!isReplay) {
      outcomeRecordedRef.current = false;
    }
    setCurrentPuzzle(p);
    setHintShown(false);
    hangingCheck.reset();
    setHadMistake(false);
    setLastDelta(null);
    puzzleStartRef.current = Date.now();
    if (!p) return;

    if (p.hasSetupMove && p.moves.length >= 2) {
      const c = new Chess(p.fen);
      const setupUci = p.moves[0];
      setFen(p.fen);
      setLastMove(undefined);
      setStatus('setup');
      const solverSide: Color = c.turn() === 'w' ? 'b' : 'w';
      setOrientation(solverSide);
      setMoveIndex(1);

      moveTimerRef.current = setTimeout(() => {
        moveTimerRef.current = null;
        try {
          const next = new Chess(p.fen);
          const mv = next.move({
            from: setupUci.slice(0, 2),
            to: setupUci.slice(2, 4),
            promotion: setupUci[4],
          });
          if (mv) {
            setFen(next.fen());
            setLastMove({ from: mv.from as Square, to: mv.to as Square });
            setStatus('solving');
            playChessSound(mv.captured ? 'capture' : 'move', prefs.overlays.soundEnabled);
          }
        } catch {
          setStatus('solving');
        }
      }, 320);
    } else {
      const c = new Chess(p.fen);
      setFen(p.fen);
      setOrientation(c.turn() as Color);
      setLastMove(undefined);
      setMoveIndex(0);
      setStatus('solving');
    }
  };

  const pickNext = (overrideMode?: TacticsMode, overrideTheme?: string, excludeId?: string) => {
    const m = overrideMode ?? mode;
    const th = overrideTheme ?? themeFilter;

    if (m === 'mistakes') {
      const due = dueMistakes.find((c) => c.refId !== excludeId) ?? dueMistakes[0];
      const p = due ? puzzleById.get(due.refId) ?? null : null;
      loadPuzzle(p);
      return;
    }

    if (m === 'woodpecker') {
      if (!activeWpSet) {
        loadPuzzle(null);
        return;
      }
      const id = activeWpSet.puzzleIds[activeWpSet.currentPuzzleIndex];
      loadPuzzle(id ? puzzleById.get(id) ?? null : null);
      return;
    }

    const next = pickAdaptivePuzzle(allPuzzles, {
      targetRating: trainingProfile.puzzleRating,
      solvedIds: new Set(trainingProfile.solvedPuzzleIds),
      theme: th,
      excludeId,
    });
    loadPuzzle(next);
  };

  useEffect(() => {
    if (!loading && allPuzzles.length > 0 && !currentPuzzle) {
      pickNext();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, allPuzzles.length]);

  const finishPuzzleOutcome = (solvedClean: boolean) => {
    if (!currentPuzzle || outcomeRecordedRef.current) return;
    outcomeRecordedRef.current = true;
    const elapsedSec = (Date.now() - puzzleStartRef.current) / 1000;

    if (solvedClean) {
      setSessionDone((n) => (n + 1) % (SESSION_ROUND_SIZE + 1) || SESSION_ROUND_SIZE);
      setComboPopKey((k) => k + 1);
    }

    // 1. Update profile + honest dailyActivity XP
    if (mode === 'adaptive') {
      const upd = updatePuzzleRating(
        trainingProfile.puzzleRating,
        trainingProfile.puzzleRd,
        currentPuzzle.rating,
        solvedClean
      );
      setLastDelta(upd.delta);
      const solvedSet = new Set(trainingProfile.solvedPuzzleIds);
      if (solvedClean) solvedSet.add(currentPuzzle.id);
      const nextStreak = solvedClean ? trainingProfile.streak + 1 : 0;
      let nextProfile: TrainingProfile = {
        ...trainingProfile,
        puzzleRating: upd.newRating,
        puzzleRd: upd.newRd,
        solvedCount: trainingProfile.solvedCount + (solvedClean ? 1 : 0),
        failedCount: trainingProfile.failedCount + (solvedClean ? 0 : 1),
        streak: nextStreak,
        bestStreak: Math.max(trainingProfile.bestStreak, nextStreak),
        solvedPuzzleIds: [...solvedSet],
      };
      if (solvedClean) {
        nextProfile = recordDailyActivity(nextProfile, 'tactics');
      }
      onUpdateProfile(nextProfile);
    } else if (solvedClean) {
      const nextStreak = trainingProfile.streak + 1;
      const nextProfile = recordDailyActivity(
        {
          ...trainingProfile,
          solvedCount: trainingProfile.solvedCount + 1,
          streak: nextStreak,
          bestStreak: Math.max(trainingProfile.bestStreak, nextStreak),
        },
        'tactics'
      );
      onUpdateProfile(nextProfile);
    }

    // 2. SRS Mistake Queue maintenance
    const existingCard = srsCards.find(
      (c) => c.kind === 'tactic_mistake' && c.refId === currentPuzzle.id
    );
    if (!solvedClean) {
      const base =
        existingCard ??
        createSrsCard({
          id: `srs_tac_${currentPuzzle.id}`,
          kind: 'tactic_mistake',
          refId: currentPuzzle.id,
          title: currentPuzzle.label ?? `Задача #${currentPuzzle.id} (${currentPuzzle.rating})`,
          subtitle: currentPuzzle.themes.map((t) => TACTIC_THEME_RU[t] ?? t).slice(0, 2).join(', '),
        });
      onSaveSrsCard(reviewSrsCard(base, 1));
    } else if (existingCard) {
      onSaveSrsCard(reviewSrsCard(existingCard, 4));
    }

    // 3. Woodpecker cycle progress
    if (mode === 'woodpecker' && activeWpSet) {
      const updatedSet = recordWoodpeckerAttempt(activeWpSet, solvedClean, elapsedSec);
      onSaveWoodpecker(updatedSet);
    }
  };

  const handleUserMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (!currentPuzzle || (status !== 'solving' && status !== 'wrong' && status !== 'revealed')) return;
    const c = new Chess(fen);
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!mv) return;

    const playedUci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
    const expectedUci = currentPuzzle.moves[moveIndex];
    const isExactMatch = playedUci === expectedUci;
    const isImmediateMate = c.isCheckmate();

    if (isExactMatch || isImmediateMate) {
      setFen(c.fen());
      setLastMove({ from, to });
      setHintShown(false);
      const nextIdx = moveIndex + 1;

      if (isImmediateMate || nextIdx >= currentPuzzle.moves.length) {
        setStatus('solved');
        playChessSound('success', prefs.overlays.soundEnabled);
        finishPuzzleOutcome(!hadMistake);
      } else {
        playChessSound(mv.captured ? 'capture' : 'move', prefs.overlays.soundEnabled);
        setStatus('setup');
        const replyUci = currentPuzzle.moves[nextIdx];
        clearMoveTimer();
        moveTimerRef.current = setTimeout(() => {
          moveTimerRef.current = null;
          try {
            const afterReply = new Chess(c.fen());
            const rMv = afterReply.move({
              from: replyUci.slice(0, 2),
              to: replyUci.slice(2, 4),
              promotion: replyUci[4],
            });
            if (rMv) {
              setFen(afterReply.fen());
              setLastMove({ from: rMv.from as Square, to: rMv.to as Square });
              setMoveIndex(nextIdx + 1);
              setStatus('solving');
              playChessSound(rMv.captured ? 'capture' : 'move', prefs.overlays.soundEnabled);
            }
          } catch {
            setStatus('solving');
          }
        }, 300);
      }
    } else {
      playChessSound('blunder', prefs.overlays.soundEnabled);
      setStatus('wrong');
      if (!hadMistake) {
        setHadMistake(true);
        finishPuzzleOutcome(false);
      }
    }
  };

  const handleRevealSolution = () => {
    if (!currentPuzzle) return;
    if (!hadMistake && status !== 'solved') {
      setHadMistake(true);
      finishPuzzleOutcome(false);
    }
    setHintShown(true);
    setStatus('revealed');
  };

  const handleCreateWoodpecker = () => {
    let sourcePool: TacticPuzzle[];
    if (wpSource === 'pgn_blunder') {
      sourcePool = trainingProfile.customPuzzles;
    } else {
      sourcePool = library.filter((p) => {
        if (wpTheme !== 'all' && !p.themes.includes(wpTheme)) return false;
        return Math.abs(p.rating - trainingProfile.puzzleRating) <= 260;
      });
      if (sourcePool.length < wpSize) {
        sourcePool = library.filter((p) => wpTheme === 'all' || p.themes.includes(wpTheme));
      }
    }

    const pickedIds = sourcePool
      .slice()
      .sort(() => Math.random() - 0.5)
      .slice(0, Math.min(wpSize, sourcePool.length))
      .map((p) => p.id);

    if (pickedIds.length === 0) return;
    const set = createWoodpeckerSet({
      name: wpName.trim() || `Сет Дятла (${pickedIds.length})`,
      puzzleIds: pickedIds,
      sourceKind: wpSource,
    });
    onSaveWoodpecker(set);
    setActiveWpId(set.id);
    setMode('woodpecker');
    setWpModalOpen(false);
    loadPuzzle(puzzleById.get(pickedIds[0]) ?? null);
  };

  const arrows = useMemo<BoardArrow[]>(() => {
    if (!hintShown || !currentPuzzle) return [];
    const expected = currentPuzzle.moves[moveIndex];
    if (!expected || expected.length < 4) return [];
    return [
      {
        from: expected.slice(0, 2) as Square,
        to: expected.slice(2, 4) as Square,
        kind: 'best',
      },
    ];
  }, [hintShown, currentPuzzle, moveIndex]);

  const wpCycleFinished =
    mode === 'woodpecker' &&
    activeWpSet &&
    activeWpSet.currentPuzzleIndex >= activeWpSet.puzzleIds.length;

  // Progress bar value: Woodpecker cycle or 10-puzzle session
  const progressInfo = useMemo(() => {
    if (mode === 'woodpecker' && activeWpSet && activeWpSet.puzzleIds.length > 0) {
      const done = Math.min(activeWpSet.currentPuzzleIndex, activeWpSet.puzzleIds.length);
      const total = activeWpSet.puzzleIds.length;
      return { done, total, pct: Math.round((done / total) * 100) };
    }
    const done = sessionDone;
    return { done, total: SESSION_ROUND_SIZE, pct: Math.round((done / SESSION_ROUND_SIZE) * 100) };
  }, [mode, activeWpSet, sessionDone]);

  // Live feedback banner content (directly below board for mobile one-screen UX)
  const feedbackBanner = (() => {
    if (status === 'solved') {
      return {
        tone: 'solved' as const,
        title: hadMistake ? 'Решено со второй попытки' : 'Идеально! Задача решена чисто',
        sub: hadMistake
          ? 'Переходите к следующей позиции'
          : `Комбо ×${trainingProfile.streak} (+${XP_REWARDS.tactics} XP к цели дня)`,
      };
    }
    if (status === 'wrong') {
      return {
        tone: 'wrong' as const,
        title: 'Неточный ход',
        sub: hangingCheck.active
          ? hangingCheck.count > 0
            ? `Под угрозой: ${hangingCheck.count} фиг. Сходите снова или нажмите «Заново»`
            : 'Фигур под прямой угрозой нет. Сходите снова или нажмите «Заново»'
          : 'Добавлено в SRS — сходите снова или нажмите «Заново»',
      };
    }
    if (status === 'revealed') {
      return {
        tone: 'hint' as const,
        title: 'Решение показано на доске',
        sub: 'Выполните выделенный ход, чтобы закрепить тактический мотив',
      };
    }
    return {
      tone: 'idle' as const,
      title: currentPuzzle
        ? `Ход ${orientation === 'w' ? 'белых' : 'чёрных'} — найдите лучший ход`
        : loading
          ? 'Загрузка базы задач...'
          : 'Выберите режим или создайте сет',
      sub:
        hintShown
          ? 'Стрелка указывает сильнейший ход позиции'
          : hangingCheck.active
            ? hangingCheck.count > 0
              ? `Проверка угроз: под боем ${hangingCheck.count} фиг.`
              : 'Проверка угроз: незащищённых фигур нет'
            : 'Проверьте форсированные ходы: шахи, взятия и угрозы',
    };
  })();

  const bannerClasses =
    feedbackBanner.tone === 'solved'
      ? 'border-[var(--accent-emerald)] bg-[var(--accent-emerald-soft)]'
      : feedbackBanner.tone === 'wrong'
        ? 'border-[var(--accent-crimson)] bg-[var(--accent-crimson-soft)]'
        : feedbackBanner.tone === 'hint'
          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]';

  return (
    <div className="mx-auto grid min-h-0 w-full max-w-[1520px] flex-1 grid-cols-1 items-start gap-4 px-2.5 py-2 sm:p-4 lg:grid-cols-[296px_minmax(0,1fr)_356px] lg:gap-5 lg:p-5">
      {/* LEFT (Desktop sidebar, below fold on mobile): Modes, Theme Filters & Woodpecker Sets */}
      <aside className="cf-card order-3 flex min-w-0 flex-col gap-4 p-4 lg:order-1 lg:h-[690px] lg:overflow-y-auto">
        <div>
          <h2 className="font-display text-base font-semibold">Тактический тренажёр</h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            {allPuzzles.length.toLocaleString('ru-RU')} задач CC0 и ваши зевки
          </p>
        </div>

        {/* Desktop 3 Mode Switch */}
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--bg-elevated)] p-1">
          {(
            [
              { id: 'adaptive', label: 'Адаптив' },
              { id: 'mistakes', label: `Ошибки (${dueMistakes.length})` },
              { id: 'woodpecker', label: 'Дятел' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setMode(tab.id);
                pickNext(tab.id);
              }}
              className={`truncate rounded-lg px-1.5 py-1.5 text-[11px] font-semibold transition ${
                mode === tab.id
                  ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {mode === 'adaptive' && (
          <div className="space-y-3">
            <div>
              <label
                htmlFor="cf-tactics-theme"
                className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]"
              >
                Тактический мотив
              </label>
              <select
                id="cf-tactics-theme"
                value={themeFilter}
                onChange={(e) => {
                  const nextTh = e.target.value;
                  setThemeFilter(nextTh);
                  pickNext('adaptive', nextTh);
                }}
                className="min-h-[42px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-2 text-xs lg:min-h-[36px]"
              >
                <option value="all">Все мотивы ({allPuzzles.length})</option>
                {trainingProfile.customPuzzles.length > 0 && (
                  <option value="pgnBlunder">
                    Мои зевки из PGN ({trainingProfile.customPuzzles.length})
                  </option>
                )}
                {themeCounts.map(([theme, cnt]) => (
                  <option key={theme} value={theme}>
                    {TACTIC_THEME_RU[theme] ?? theme} ({cnt})
                  </option>
                ))}
              </select>
            </div>

            <div className="cf-elevated space-y-2 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">Ваш рейтинг</span>
                <span className="cf-num font-mono text-base font-bold text-[var(--accent-primary)]">
                  {trainingProfile.puzzleRating}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-muted)]">Решено / Ошибок</span>
                <span className="cf-num font-mono">
                  <span className="text-[var(--accent-emerald)]">{trainingProfile.solvedCount}</span> /{' '}
                  <span className="text-[var(--accent-crimson)]">{trainingProfile.failedCount}</span>
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text-muted)]">Комбо (рекорд)</span>
                <span className="cf-num inline-flex items-center gap-1 font-mono font-bold text-[var(--accent-streak)]">
                  <Flame className="h-3.5 w-3.5 fill-current" />
                  {trainingProfile.streak} ({trainingProfile.bestStreak})
                </span>
              </div>
            </div>
          </div>
        )}

        {mode === 'mistakes' && (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              Задачи с промахами автоматически попадают в очередь интервального повторения SM-2.
            </p>
            <div className="cf-scroll max-h-80 space-y-1.5">
              {dueMistakes.length === 0 ? (
                <div className="rounded-xl bg-[var(--bg-elevated)] p-4 text-center text-xs text-[var(--text-muted)]">
                  На сегодня просроченных ошибок нет.
                </div>
              ) : (
                dueMistakes.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => loadPuzzle(puzzleById.get(card.refId) ?? null)}
                    className={`flex min-h-[46px] w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition ${
                      currentPuzzle?.id === card.refId
                        ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] ring-1 ring-inset ring-[var(--accent-primary)]'
                        : 'bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{card.title}</div>
                      <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                        {card.subtitle} (промахов: {card.lapses})
                      </div>
                    </div>
                    <span className="cf-num ml-2 shrink-0 font-mono text-[10.5px] text-[var(--accent-streak)]">
                      {formatIntervalRu(card.intervalDays)}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {mode === 'woodpecker' && (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              <strong>Метод Дятла:</strong> повторяйте один сет в циклах, сокращая время и доводя точность до 95%+.
            </p>
            <button
              type="button"
              onClick={() => setWpModalOpen(true)}
              className="cf-btn w-full text-xs"
            >
              <Plus className="h-3.5 w-3.5" /> Создать сет Дятла
            </button>

            <div className="space-y-1.5">
              {woodpeckerSets.map((ws) => {
                const active = activeWpSet?.id === ws.id;
                const curCycle = ws.cycles[ws.currentCycleIndex];
                return (
                  <div
                    key={ws.id}
                    className={`group flex items-center justify-between gap-1 rounded-xl transition ${
                      active
                        ? 'bg-[var(--accent-primary-soft)] ring-1 ring-inset ring-[var(--accent-primary)]'
                        : 'bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveWpId(ws.id);
                        const pid = ws.puzzleIds[ws.currentPuzzleIndex];
                        loadPuzzle(pid ? puzzleById.get(pid) ?? null : null);
                      }}
                      className="min-h-[46px] min-w-0 flex-1 px-3 py-2 text-left"
                    >
                      <div className="truncate text-xs font-semibold">{ws.name}</div>
                      <div className="cf-num font-mono text-[10.5px] text-[var(--text-muted)]">
                        Цикл {curCycle?.cycleNum ?? 1} ({Math.min(ws.currentPuzzleIndex, ws.puzzleIds.length)}/{ws.puzzleIds.length})
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteWoodpecker(ws.id)}
                      className="mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--accent-crimson-soft)] hover:text-[var(--accent-crimson)]"
                      aria-label={`Удалить сет ${ws.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </aside>

      {/* CENTER: Mobile One-Screen Experience (Mode Switch + Progress/Combo + Board + Live Feedback + Action Rows) */}
      <section className="cf-mobile-stage order-1 flex min-w-0 flex-col items-center justify-start lg:order-2">
        <div className="flex w-full min-w-0 max-w-[min(100%,620px)] flex-1 flex-col space-y-2">
          {/* Mobile Compact Mode Switcher + Filter Button (< 1024px) */}
          <div className="flex items-center gap-1.5 lg:hidden">
            <div className="grid flex-1 grid-cols-3 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
              {(
                [
                  { id: 'adaptive', label: 'Адаптив' },
                  { id: 'mistakes', label: dueMistakes.length > 0 ? `SRS (${dueMistakes.length})` : 'Ошибки' },
                  { id: 'woodpecker', label: 'Дятел' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setMode(tab.id);
                    pickNext(tab.id);
                  }}
                  className={`min-h-[34px] truncate rounded-lg px-2 text-xs font-semibold transition ${
                    mode === tab.id
                      ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setFilterSheetOpen(true)}
              aria-label="Фильтр мотивов и сеты Дятла"
              className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          </div>

          {/* Session Progress Bar + Combo Pill + Puzzle Elo */}
          <div className="flex items-center gap-2 px-0.5">
            <div
              className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--bg-surface)]"
              role="progressbar"
              aria-valuenow={progressInfo.done}
              aria-valuemin={0}
              aria-valuemax={progressInfo.total}
              aria-label="Прогресс серии задач"
            >
              <div
                className="h-full rounded-full bg-[var(--accent-primary)] transition-[width] duration-300 ease-out"
                style={{ width: `${Math.max(progressInfo.pct, progressInfo.done > 0 ? 8 : 0)}%` }}
              />
            </div>

            <span className="cf-num shrink-0 font-mono text-[11px] font-bold text-[var(--text-muted)]">
              {progressInfo.done}/{progressInfo.total}
            </span>

            <span
              key={comboPopKey}
              className={`cf-num inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--accent-streak-soft)] px-2 py-0.5 font-mono text-[11.5px] font-bold text-[var(--accent-streak)] ${
                comboPopKey > 0 ? 'cf-combo-pop' : ''
              }`}
            >
              <Flame className="h-3 w-3 fill-current" />
              <span>×{trainingProfile.streak} комбо</span>
            </span>

            <span className="cf-num min-w-[54px] shrink-0 rounded-lg bg-[var(--bg-elevated)] px-2 py-0.5 text-center font-mono text-[11px] font-bold text-[var(--text-secondary)]">
              {currentPuzzle ? currentPuzzle.rating : '----'}
            </span>
          </div>

          {/* Chess Board */}
          <div className="relative">
            <InteractiveBoard
              fen={fen}
              orientation={orientation}
              interactive={
                Boolean(currentPuzzle) &&
                (status === 'solving' || status === 'wrong' || status === 'revealed')
              }
              keepAwake={Boolean(currentPuzzle) && !wpCycleFinished}
              lastMove={lastMove}
              arrows={arrows}
              overlays={{
                ...prefs.overlays,
                showControlHeatmap: false,
                showHangingPieces: hangingCheck.active,
              }}
              onMove={handleUserMove}
            />

            {wpCycleFinished && activeWpSet && (
              <div className="absolute inset-0 z-30 flex items-center justify-center rounded-xl bg-black/65 p-3 backdrop-blur-[2px]">
                <div className="cf-card flex max-w-sm flex-col items-center gap-3 p-6 text-center shadow-2xl">
                  <Trophy className="h-9 w-9 text-[var(--accent-primary)]" />
                  <h3 className="font-display text-lg font-semibold">
                    Цикл #{activeWpSet.cycles[activeWpSet.currentCycleIndex].cycleNum} завершён!
                  </h3>
                  <div className="cf-num font-mono text-xs text-[var(--text-secondary)]">
                    Точность{' '}
                    {Math.round(
                      (activeWpSet.cycles[activeWpSet.currentCycleIndex].solvedCount /
                        Math.max(1, activeWpSet.puzzleIds.length)) *
                        100
                    )}
                    % · Время{' '}
                    {formatDurationRu(activeWpSet.cycles[activeWpSet.currentCycleIndex].durationSec)}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const nextSet = startNextWoodpeckerCycle(activeWpSet);
                      onSaveWoodpecker(nextSet);
                      loadPuzzle(puzzleById.get(nextSet.puzzleIds[0]) ?? null);
                    }}
                    className="cf-btn cf-btn-primary w-full text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Начать цикл #{activeWpSet.cycles.length + 1}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Live Feedback Banner directly beneath board (always visible inside 390x844 without scrolling) */}
          <div
            role="status"
            aria-live="polite"
            className={`flex min-h-[60px] items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-2.5 transition-colors ${bannerClasses}`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {feedbackBanner.tone === 'solved' ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-[var(--accent-emerald)]" />
              ) : feedbackBanner.tone === 'wrong' ? (
                <XCircle className="h-5 w-5 shrink-0 text-[var(--accent-crimson)]" />
              ) : (
                <span
                  className={`h-3.5 w-3.5 shrink-0 rounded-sm border ${
                    orientation === 'w'
                      ? 'border-slate-500 bg-[#f4f1ea]'
                      : 'border-slate-500 bg-[#1c2028]'
                  }`}
                />
              )}
              <div className="min-w-0">
                <div className="truncate text-[13px] font-bold leading-snug text-[var(--text-primary)]">
                  {feedbackBanner.title}
                </div>
                <div className="truncate text-[11.5px] leading-snug text-[var(--text-secondary)]">
                  {feedbackBanner.sub}
                </div>
              </div>
            </div>

            {lastDelta !== null && (
              <span
                className={`cf-num min-w-[66px] shrink-0 rounded-lg px-2 py-1 text-center font-mono text-xs font-extrabold ${
                  lastDelta >= 0
                    ? 'bg-[var(--accent-emerald)] text-[#041b13]'
                    : 'bg-[var(--accent-crimson)] text-white'
                }`}
              >
                {lastDelta >= 0 ? `+${lastDelta}` : lastDelta} Elo
              </span>
            )}
          </div>

          {/* Action Rows >= 44px — replay/skip directly on first screen without scrolling */}
          {status === 'solved' ? (
            <div className="space-y-1.5">
              <div className="grid grid-cols-[1fr_1.5fr] gap-2">
                <button
                  type="button"
                  disabled={!currentPuzzle}
                  onClick={() => currentPuzzle && loadPuzzle(currentPuzzle, true)}
                  className="cf-btn cf-btn-touch text-xs"
                >
                  <RotateCcw className="h-4 w-4 shrink-0" />
                  <span>Повторить</span>
                </button>
                <button
                  type="button"
                  onClick={() => pickNext(mode, themeFilter, currentPuzzle?.id)}
                  className="cf-btn cf-btn-primary cf-btn-touch text-sm"
                >
                  <span>Следующая</span>
                  <ArrowRight className="h-4 w-4 shrink-0" />
                </button>
              </div>
              {currentPuzzle && (
                <div className="flex items-center justify-between gap-2 pt-0.5 lg:hidden">
                  <div className="flex min-w-0 flex-wrap gap-1">
                    {currentPuzzle.themes.slice(0, 3).map((t) => (
                      <span
                        key={t}
                        className="rounded-md bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-primary)]"
                      >
                        {TACTIC_THEME_RU[t] ?? t}
                      </span>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenInAnalyzer(
                        createEmptyGame(fen, currentPuzzle.label ?? `Задача #${currentPuzzle.id}`)
                      )
                    }
                    className="cf-btn cf-btn-compact shrink-0 gap-1 text-xs"
                  >
                    <LineChart className="h-3.5 w-3.5" />
                    <span>В Анализ</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                <button
                  type="button"
                  aria-pressed={hangingCheck.active}
                  disabled={!currentPuzzle}
                  onClick={hangingCheck.toggle}
                  title="Проверить фигуры под угрозой (подсказка на текущий ход)"
                  className={`cf-btn cf-btn-touch gap-1 px-1.5 text-xs ${hangingCheck.active ? 'cf-chip-active' : ''}`}
                >
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{hangingCheck.buttonLabel}</span>
                </button>
                <button
                  type="button"
                  disabled={!currentPuzzle}
                  onClick={() => setHintShown(true)}
                  className={`cf-btn cf-btn-touch gap-1 px-1.5 text-xs ${hintShown ? 'cf-chip-active' : ''}`}
                >
                  <Lightbulb className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Подсказка</span>
                </button>
                <button
                  type="button"
                  disabled={!currentPuzzle}
                  onClick={handleRevealSolution}
                  className="cf-btn cf-btn-touch gap-1 px-1.5 text-xs"
                >
                  <Eye className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Решение</span>
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                <button
                  type="button"
                  disabled={!currentPuzzle}
                  onClick={() => currentPuzzle && loadPuzzle(currentPuzzle, true)}
                  className={`cf-btn cf-btn-touch gap-1 px-1.5 text-xs ${
                    status === 'wrong' ? 'cf-btn-primary' : ''
                  }`}
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Заново</span>
                </button>
                <button
                  type="button"
                  disabled={!currentPuzzle}
                  onClick={() =>
                    currentPuzzle &&
                    onOpenInAnalyzer(
                      createEmptyGame(fen, currentPuzzle.label ?? `Задача #${currentPuzzle.id}`)
                    )
                  }
                  className="cf-btn cf-btn-touch gap-1 px-1.5 text-xs"
                >
                  <LineChart className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">В Анализ</span>
                </button>
                <button
                  type="button"
                  disabled={!currentPuzzle}
                  onClick={() => pickNext(mode, themeFilter, currentPuzzle?.id)}
                  className="cf-btn cf-btn-touch gap-1 px-1.5 text-xs"
                >
                  <span className="truncate">Пропустить</span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={() => detailsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            className="mt-auto flex w-full items-center justify-center gap-1 pt-2 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)] lg:hidden"
          >
            <span>Детали задачи и статистика</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {/* RIGHT: Motifs, Woodpecker Cycles & Skip */}
      <aside
        ref={detailsRef}
        className="cf-card order-2 flex min-w-0 scroll-mt-14 flex-col gap-4 p-4 lg:order-3 lg:h-[690px] lg:overflow-y-auto"
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
          <div className="flex items-center gap-2">
            <Crosshair className="h-4 w-4 text-[var(--accent-primary)]" />
            <span className="text-xs font-bold text-[var(--text-secondary)]">Детали задачи</span>
          </div>
          <button
            type="button"
            onClick={() => pickNext(mode, themeFilter, currentPuzzle?.id)}
            className="cf-btn cf-btn-compact cf-btn-ghost text-xs text-[var(--accent-primary)]"
          >
            Пропустить →
          </button>
        </div>

        {currentPuzzle && (
          <div className="space-y-2.5">
            {currentPuzzle.label && (
              <div className="text-xs font-semibold text-[var(--text-primary)]">{currentPuzzle.label}</div>
            )}
            <div className="text-xs font-medium text-[var(--text-muted)]">
              Темы {status === 'solved' || status === 'revealed' ? '' : '(откроются после решения)'}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {status === 'solved' || status === 'revealed' ? (
                currentPuzzle.themes.map((t) => (
                  <span
                    key={t}
                    className="rounded-lg bg-[var(--accent-primary-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-primary)]"
                  >
                    {TACTIC_THEME_RU[t] ?? t}
                  </span>
                ))
              ) : (
                <span className="cf-num rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-muted)]">
                  Глубина: {Math.ceil((currentPuzzle.moves.length - (currentPuzzle.hasSetupMove ? 1 : 0)) / 2)} ход.
                </span>
              )}
            </div>
          </div>
        )}

        {/* Woodpecker Cycles Comparison */}
        {mode === 'woodpecker' && activeWpSet && (
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-secondary)]">
              <span className="flex items-center gap-1.5">
                <Flame className="h-3.5 w-3.5 text-[var(--accent-streak)]" />
                Циклы Дятла
              </span>
              <span className="cf-num font-mono">
                {Math.min(activeWpSet.currentPuzzleIndex, activeWpSet.puzzleIds.length)}/{activeWpSet.puzzleIds.length}
              </span>
            </div>
            <div className="space-y-1.5">
              {activeWpSet.cycles.map((cyc) => {
                const done = cyc.solvedCount + cyc.failedCount;
                const acc = done > 0 ? Math.round((cyc.solvedCount / done) * 100) : 0;
                return (
                  <div
                    key={cyc.cycleNum}
                    className="cf-elevated flex items-center justify-between px-3 py-2 text-xs"
                  >
                    <span className="font-semibold">Цикл #{cyc.cycleNum}</span>
                    <div className="cf-num flex items-center gap-3 font-mono text-[11px]">
                      <span className="font-bold text-[var(--accent-emerald)]">{acc}%</span>
                      <span className="flex items-center gap-1 text-[var(--text-muted)]">
                        <Clock className="h-3 w-3" /> {formatDurationRu(cyc.durationSec)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {currentPuzzle && (
          <button
            type="button"
            onClick={() => loadPuzzle(currentPuzzle, true)}
            className="cf-btn mt-auto w-full text-xs"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Повторить эту позицию
          </button>
        )}
      </aside>

      {/* Mobile Bottom Sheet for Theme Filter & Woodpecker Creation */}
      <BottomSheet
        open={filterSheetOpen}
        title="Мотивы и сеты Дятла"
        onClose={() => setFilterSheetOpen(false)}
      >
        <div className="space-y-4">
          <div>
            <label
              htmlFor="cf-mobile-tactics-theme"
              className="mb-1.5 block text-xs font-semibold text-[var(--text-secondary)]"
            >
              Фильтр мотива (Адаптив)
            </label>
            <select
              id="cf-mobile-tactics-theme"
              value={themeFilter}
              onChange={(e) => {
                const nextTh = e.target.value;
                setThemeFilter(nextTh);
                setMode('adaptive');
                pickNext('adaptive', nextTh);
                setFilterSheetOpen(false);
              }}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm"
            >
              <option value="all">Все мотивы ({allPuzzles.length})</option>
              {trainingProfile.customPuzzles.length > 0 && (
                <option value="pgnBlunder">
                  Мои зевки из PGN ({trainingProfile.customPuzzles.length})
                </option>
              )}
              {themeCounts.map(([theme, cnt]) => (
                <option key={theme} value={theme}>
                  {TACTIC_THEME_RU[theme] ?? theme} ({cnt})
                </option>
              ))}
            </select>
          </div>

          <div className="border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              onClick={() => {
                setFilterSheetOpen(false);
                setWpModalOpen(true);
              }}
              className="cf-btn cf-btn-primary w-full text-xs"
            >
              <Plus className="h-4 w-4" /> Создать новый сет Дятла
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* CREATE WOODPECKER SET MODAL */}
      <ModalDialog
        open={wpModalOpen}
        title="Создать сет для Метода Дятла"
        onClose={() => setWpModalOpen(false)}
      >
        <div className="space-y-4">
          <div>
            <label
              htmlFor="cf-wp-name"
              className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
            >
              Название сета
            </label>
            <input
              id="cf-wp-name"
              type="text"
              value={wpName}
              onChange={(e) => setWpName(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm lg:min-h-[38px]"
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setWpSource('builtin')}
              className={`cf-btn text-xs ${wpSource === 'builtin' ? 'cf-chip-active' : ''}`}
            >
              Из базы задач CC0
            </button>
            <button
              type="button"
              disabled={trainingProfile.customPuzzles.length === 0}
              onClick={() => setWpSource('pgn_blunder')}
              className={`cf-btn text-xs ${wpSource === 'pgn_blunder' ? 'cf-chip-active' : ''}`}
            >
              Из моих зевков PGN ({trainingProfile.customPuzzles.length})
            </button>
          </div>

          {wpSource === 'builtin' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="cf-wp-size"
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Размер сета
                </label>
                <select
                  id="cf-wp-size"
                  value={wpSize}
                  onChange={(e) => setWpSize(Number(e.target.value))}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-2 text-xs lg:min-h-[38px]"
                >
                  <option value={12}>12 задач (быстрый)</option>
                  <option value={24}>24 задачи (стандарт)</option>
                  <option value={40}>40 задач (интенсив)</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="cf-wp-theme"
                  className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Мотив
                </label>
                <select
                  id="cf-wp-theme"
                  value={wpTheme}
                  onChange={(e) => setWpTheme(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-2 text-xs lg:min-h-[38px]"
                >
                  <option value="all">Все мотивы (~{trainingProfile.puzzleRating} Elo)</option>
                  {themeCounts.slice(0, 16).map(([th]) => (
                    <option key={th} value={th}>
                      {TACTIC_THEME_RU[th] ?? th}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button type="button" onClick={() => setWpModalOpen(false)} className="cf-btn text-xs">
              Отмена
            </button>
            <button type="button" onClick={handleCreateWoodpecker} className="cf-btn cf-btn-primary text-xs">
              Создать и начать Цикл #1
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};
