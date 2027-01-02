import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GraduationCap,
  Lightbulb,
  Plus,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import type { BoardArrow, Color, PieceSymbol, Square, UserPreferences } from '../types/chess';
import type {
  OpeningBranch,
  OpeningRepertoire,
  SrsCard,
  TrainingProfile,
} from '../types/training';
import { parseMultiPgn } from '../chess/pgnParser';
import { loadOpeningsLibrary } from '../storage/contentLoader';
import { recordDailyActivity } from '../training/dailyQuest';
import {
  createSrsCard,
  formatIntervalRu,
  getDueCards,
  isCardDue,
  reviewSrsCard,
} from '../training/srs';
import { formatSan } from '../utils/notation';
import { playChessSound } from '../utils/sound';
import { useHangingCheck } from '../utils/useHangingCheck';
import { InteractiveBoard } from '../components/InteractiveBoard';
import { ModalDialog } from '../components/ModalDialog';

interface OpeningsPageProps {
  prefs: UserPreferences;
  trainingProfile: TrainingProfile;
  srsCards: SrsCard[];
  onSaveSrsCard: (card: SrsCard) => void;
  onUpdateProfile: (next: TrainingProfile) => void;
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

export const OpeningsPage: React.FC<OpeningsPageProps> = ({
  prefs,
  trainingProfile,
  srsCards,
  onSaveSrsCard,
  onUpdateProfile,
}) => {
  const [builtin, setBuiltin] = useState<OpeningRepertoire[]>([]);
  const [sideFilter, setSideFilter] = useState<'w' | 'b' | 'custom'>('w');
  const [selectedOpId, setSelectedOpId] = useState<string>('op_italian');
  const [selectedBranchId, setSelectedBranchId] = useState<string>('');
  const [viewMode, setViewMode] = useState<'study' | 'drill'>('study');

  // Study / Drill board state
  const [ply, setPly] = useState(0);
  const [drillMistakes, setDrillMistakes] = useState(0);
  const [drillHint, setDrillHint] = useState(false);
  const [drillFeedback, setDrillFeedback] = useState<string | null>(null);
  const [drillCompleted, setDrillCompleted] = useState(false);

  // Custom PGN Repertoire modal
  const [customModalOpen, setCustomModalOpen] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customSide, setCustomSide] = useState<Color>('w');
  const [customPgn, setCustomPgn] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadOpeningsLibrary().then((list) => {
      if (!cancelled) setBuiltin(list);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const allRepertoires = useMemo(
    () => [...trainingProfile.customOpenings, ...builtin],
    [trainingProfile.customOpenings, builtin]
  );

  const visibleList = useMemo(() => {
    if (sideFilter === 'custom') return trainingProfile.customOpenings;
    return allRepertoires.filter((o) => o.side === sideFilter && !o.isCustom);
  }, [allRepertoires, trainingProfile.customOpenings, sideFilter]);

  const activeOp = useMemo(
    () => allRepertoires.find((o) => o.id === selectedOpId) ?? visibleList[0] ?? allRepertoires[0] ?? null,
    [allRepertoires, visibleList, selectedOpId]
  );

  const activeBranch: OpeningBranch | null = useMemo(() => {
    if (!activeOp) return null;
    return activeOp.branches.find((b) => b.id === selectedBranchId) ?? activeOp.branches[0] ?? null;
  }, [activeOp, selectedBranchId]);

  const srsByRef = useMemo(() => {
    const map = new Map<string, SrsCard>();
    for (const c of srsCards) {
      if (c.kind === 'opening') map.set(c.refId, c);
    }
    return map;
  }, [srsCards]);

  const dueOpeningCards = useMemo(() => getDueCards(srsCards, 'opening'), [srsCards]);

  // Reset board when switching branch or mode
  useEffect(() => {
    setPly(0);
    setDrillMistakes(0);
    setDrillHint(false);
    setDrillFeedback(null);
    setDrillCompleted(false);
  }, [activeOp?.id, activeBranch?.id, viewMode]);

  // Compute current FEN and last move for `ply`
  const { currentFen, lastMove } = useMemo(() => {
    if (!activeBranch) return { currentFen: START_FEN, lastMove: undefined };
    const c = new Chess();
    let lm: { from: Square; to: Square } | undefined;
    for (let i = 0; i < Math.min(ply, activeBranch.movesUci.length); i++) {
      const u = activeBranch.movesUci[i];
      if (!u || u.length < 4) break;
      try {
        const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
        if (mv) lm = { from: mv.from as Square, to: mv.to as Square };
        else break;
      } catch {
        break;
      }
    }
    return { currentFen: c.fen(), lastMove: lm };
  }, [activeBranch, ply]);

  const hangingCheck = useHangingCheck(currentFen);
  const detailsAsideRef = useRef<HTMLElement>(null);

  // In Drill mode: auto-play opponent's half-moves!
  useEffect(() => {
    if (viewMode !== 'drill' || !activeOp || !activeBranch || drillCompleted) return;
    if (ply >= activeBranch.movesUci.length) {
      setDrillCompleted(true);
      return;
    }
    const c = new Chess(currentFen);
    if (c.turn() === activeOp.side) return; // User's turn!

    const timer = setTimeout(() => {
      const u = activeBranch.movesUci[ply];
      if (!u) return;
      setPly((p) => p + 1);
      setDrillHint(false);
      playChessSound('move', prefs.overlays.soundEnabled);
    }, 340);

    return () => clearTimeout(timer);
  }, [viewMode, activeOp, activeBranch, ply, currentFen, drillCompleted, prefs.overlays.soundEnabled]);

  const handleDrillMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (viewMode !== 'drill' || !activeOp || !activeBranch || drillCompleted) return;
    const expectedUci = activeBranch.movesUci[ply];
    if (!expectedUci) return;

    const uci = `${from}${to}${promotion ?? ''}`;
    if (uci === expectedUci) {
      const nextPly = ply + 1;
      setPly(nextPly);
      setDrillHint(false);
      setDrillFeedback(null);
      const isDone = nextPly >= activeBranch.movesUci.length;
      playChessSound(isDone ? 'success' : 'move', prefs.overlays.soundEnabled);
      if (isDone) setDrillCompleted(true);
    } else {
      setDrillMistakes((m) => m + 1);
      setDrillHint(true);
      const expectedSan = activeBranch.movesSan[ply];
      setDrillFeedback(
        `По репертуару здесь сильнее ${formatSan(expectedSan, prefs.notation, activeOp.side)} (показано зелёной стрелкой).`
      );
      playChessSound('blunder', prefs.overlays.soundEnabled);
    }
  };

  const gradeCurrentBranchSrs = (quality: 2 | 3 | 4 | 5) => {
    if (!activeOp || !activeBranch) return;
    const refId = `${activeOp.id}::${activeBranch.id}`;
    const existing =
      srsByRef.get(refId) ??
      createSrsCard({
        id: `srs_op_${refId}`,
        kind: 'opening',
        refId,
        title: `${activeOp.ecoCode} ${activeOp.name}`,
        subtitle: activeBranch.name,
      });
    const updated = reviewSrsCard(existing, quality);
    onSaveSrsCard(updated);
    onUpdateProfile(recordDailyActivity(trainingProfile, 'openings'));
    playChessSound('success', prefs.overlays.soundEnabled);

    // Jump to next branch in same opening or reset
    const idx = activeOp.branches.findIndex((b) => b.id === activeBranch.id);
    if (idx >= 0 && idx + 1 < activeOp.branches.length) {
      setSelectedBranchId(activeOp.branches[idx + 1].id);
    } else {
      setPly(0);
      setDrillMistakes(0);
      setDrillCompleted(false);
    }
  };

  const handleImportCustomRepertoire = () => {
    setCustomError(null);
    if (!customName.trim() || !customPgn.trim()) {
      setCustomError('Укажите название и вставьте хотя бы одну PGN-ветку.');
      return;
    }
    const parsed = parseMultiPgn(customPgn, 'pgn');
    if (parsed.length === 0) {
      setCustomError('Не удалось распознать корректные шахматные ходы в PGN.');
      return;
    }
    const branches: OpeningBranch[] = parsed
      .filter((g) => g.mainlineIds.length > 2)
      .slice(0, 12)
      .map((g, idx) => {
        const movesSan = g.mainlineIds.slice(1).map((id) => g.nodes[id].san);
        const movesUci = g.mainlineIds.slice(1).map((id) => g.nodes[id].uci);
        const lastNode = g.nodes[g.mainlineIds[g.mainlineIds.length - 1]];
        return {
          id: `custom_b${idx + 1}`,
          name: g.event !== 'Анализ партии' ? g.event : `Ветка #${idx + 1}`,
          movesSan,
          movesUci,
          fenEnd: lastNode.fen,
          plan: 'Пользовательская ветка из импортированного PGN.',
        };
      });

    if (branches.length === 0) {
      setCustomError('Ветка должна содержать минимум 2 полухода.');
      return;
    }

    const rep: OpeningRepertoire = {
      id: `op_custom_${Date.now().toString(36)}`,
      ecoCode: parsed[0].eco?.code ?? 'PGN',
      name: customName.trim(),
      side: customSide,
      level: 'intermediate',
      summary: `Пользовательский PGN-репертуар (${branches.length} веток).`,
      keyPlans: ['Отрабатывайте ветки в режиме SRS до безошибочного воспроизведения.'],
      branches,
      isCustom: true,
    };

    onUpdateProfile({
      ...trainingProfile,
      customOpenings: [rep, ...trainingProfile.customOpenings],
    });
    setSideFilter('custom');
    setSelectedOpId(rep.id);
    setSelectedBranchId(branches[0].id);
    setCustomModalOpen(false);
    setCustomName('');
    setCustomPgn('');
  };

  const boardArrows = useMemo<BoardArrow[]>(() => {
    if (!activeBranch) return [];
    const showNext = viewMode === 'study' || drillHint;
    const nextUci = activeBranch.movesUci[ply];
    if (!showNext || !nextUci || nextUci.length < 4) return [];
    return [
      {
        from: nextUci.slice(0, 2) as Square,
        to: nextUci.slice(2, 4) as Square,
        kind: viewMode === 'drill' ? 'best' : 'plan',
      },
    ];
  }, [activeBranch, ply, viewMode, drillHint]);

  const activeSrsCard =
    activeOp && activeBranch ? srsByRef.get(`${activeOp.id}::${activeBranch.id}`) : undefined;

  return (
    <div className="mx-auto grid min-h-0 w-full max-w-[1520px] flex-1 grid-cols-1 items-start gap-4 px-2.5 py-2.5 sm:gap-5 sm:p-4 lg:grid-cols-[296px_minmax(0,1fr)_364px] lg:p-5">
      {/* LEFT: 18 Repertoires + Custom PGN + Due SRS */}
      <aside className="cf-card order-3 flex max-h-[320px] min-w-0 flex-col overflow-hidden lg:order-1 lg:h-[676px] lg:max-h-none">
        <div className="space-y-2.5 border-b border-[var(--border-subtle)] p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Репертуары ({allRepertoires.length})
            </span>
            <button
              type="button"
              onClick={() => setCustomModalOpen(true)}
              className="cf-btn cf-btn-primary px-2 py-1 text-[11px]"
            >
              <Plus className="h-3.5 w-3.5" /> Свой PGN
            </button>
          </div>

          <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--bg-elevated)] p-1">
            {(
              [
                { id: 'w', label: 'Белые (9)' },
                { id: 'b', label: 'Чёрные (9)' },
                { id: 'custom', label: `Свои (${trainingProfile.customOpenings.length})` },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setSideFilter(t.id)}
                className={`rounded-lg py-1.5 text-[11px] font-semibold transition ${
                  sideFilter === t.id
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {dueOpeningCards.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const first = dueOpeningCards[0];
                const [opId, brId] = first.refId.split('::');
                setSelectedOpId(opId);
                setSelectedBranchId(brId);
                setViewMode('drill');
              }}
              className="cf-btn cf-chip-active w-full text-xs"
            >
              <BookOpen className="h-3.5 w-3.5" /> Повторить по SRS ({dueOpeningCards.length})
            </button>
          )}
        </div>

        <div className="cf-scroll flex-1 space-y-1.5 p-2.5">
          {visibleList.length === 0 ? (
            <div className="p-6 text-center text-xs text-[var(--text-muted)]">
              Нажмите «+ Свой PGN», чтобы загрузить свой дебютный файл в тренажёр SRS.
            </div>
          ) : (
            visibleList.map((op) => {
              const active = activeOp?.id === op.id;
              const dueCount = op.branches.filter((b) => {
                const card = srsByRef.get(`${op.id}::${b.id}`);
                return card && isCardDue(card);
              }).length;
              return (
                <button
                  key={op.id}
                  type="button"
                  onClick={() => {
                    setSelectedOpId(op.id);
                    setSelectedBranchId(op.branches[0]?.id ?? '');
                  }}
                  className={`flex w-full items-start justify-between gap-2 rounded-xl border p-2.5 text-left transition ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-transparent hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] font-bold text-[var(--accent-primary)]">
                        {op.ecoCode}
                      </span>
                      <span className="truncate text-xs font-semibold">{op.name}</span>
                    </div>
                    <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">
                      {op.branches.length} веток ·{' '}
                      {op.level === 'base' ? 'База' : op.level === 'intermediate' ? 'Средний' : 'Продвинутый'}
                    </div>
                  </div>
                  {dueCount > 0 && (
                    <span className="shrink-0 rounded-full bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-300">
                      {dueCount}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* CENTER: Board + Study / SRS Drill Controls */}
      <section className="cf-mobile-stage order-1 flex min-w-0 flex-col items-center justify-start lg:order-2">
        <div className="flex w-full min-w-0 max-w-[min(100%,620px)] flex-1 flex-col space-y-2.5">
          {/* Header Mode Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="min-w-0">
              <div className="font-display truncate text-base font-semibold">
                {activeOp ? `${activeOp.ecoCode} ${activeOp.name}` : 'Дебютный тренажёр'}
              </div>
              {activeBranch && (
                <div className="truncate text-[11px] text-[var(--text-muted)]">{activeBranch.name}</div>
              )}
            </div>
            <div className="flex shrink-0 gap-1 rounded-xl bg-[var(--bg-elevated)] p-1">
              <button
                type="button"
                onClick={() => setViewMode('study')}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  viewMode === 'study'
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                Изучение
              </button>
              <button
                type="button"
                onClick={() => setViewMode('drill')}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  viewMode === 'drill'
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                    : 'text-[var(--text-muted)]'
                }`}
              >
                Тренировка SRS
              </button>
            </div>
          </div>

          <InteractiveBoard
            fen={currentFen}
            orientation={activeOp?.side ?? 'w'}
            interactive={viewMode === 'drill' && !drillCompleted}
            keepAwake={Boolean(activeBranch)}
            lastMove={lastMove}
            arrows={boardArrows}
            overlays={{
              ...prefs.overlays,
              showControlHeatmap: false,
              showHangingPieces: hangingCheck.active,
            }}
            onMove={handleDrillMove}
          />

          {/* Balanced grid controls on mobile, single row on desktop */}
          {viewMode === 'study' ? (
            <div className="space-y-1.5 lg:flex lg:items-center lg:justify-between lg:gap-2 lg:space-y-0">
              <div className="grid grid-cols-4 gap-1.5 lg:flex lg:items-center">
                <button
                  type="button"
                  disabled={ply <= 0}
                  onClick={() => setPly((p) => Math.max(0, p - 1))}
                  aria-label="Предыдущий ход"
                  className="cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5"
                >
                  <ChevronLeft className="h-4 w-4 shrink-0" />
                  <span className="hidden truncate sm:inline">Назад</span>
                </button>
                <button
                  type="button"
                  disabled={!activeBranch || ply >= activeBranch.movesUci.length}
                  onClick={() => {
                    setPly((p) => p + 1);
                    playChessSound('move', prefs.overlays.soundEnabled);
                  }}
                  aria-label="Следующий ход"
                  className="cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5"
                >
                  <span className="hidden truncate sm:inline">Вперёд</span>
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </button>
                <button
                  type="button"
                  onClick={() => setPly(0)}
                  className="cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5"
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Сначала</span>
                </button>
                <button
                  type="button"
                  aria-pressed={hangingCheck.active}
                  onClick={hangingCheck.toggle}
                  title="Проверить фигуры под угрозой"
                  className={`cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5 ${hangingCheck.active ? 'cf-chip-active' : ''}`}
                >
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{hangingCheck.buttonLabel}</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setViewMode('drill')}
                className="cf-btn cf-btn-primary w-full whitespace-nowrap px-3 py-1.5 text-xs lg:ml-auto lg:w-auto"
              >
                <GraduationCap className="h-3.5 w-3.5 shrink-0" /> Закрепить по SRS
              </button>
            </div>
          ) : (
            <div className="space-y-1.5 lg:flex lg:items-center lg:justify-between lg:gap-2 lg:space-y-0">
              <div className="grid grid-cols-3 gap-1.5 lg:flex lg:items-center">
                <button
                  type="button"
                  disabled={drillCompleted}
                  onClick={() => setDrillHint(true)}
                  className="cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5"
                >
                  <Lightbulb className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Подсказка</span>
                </button>
                <button
                  type="button"
                  aria-pressed={hangingCheck.active}
                  disabled={drillCompleted}
                  onClick={hangingCheck.toggle}
                  title="Проверить фигуры под угрозой (подсказка на текущий ход)"
                  className={`cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5 ${hangingCheck.active ? 'cf-chip-active' : ''}`}
                >
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{hangingCheck.buttonLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPly(0);
                    setDrillMistakes(0);
                    setDrillCompleted(false);
                    setDrillFeedback(null);
                    hangingCheck.reset();
                  }}
                  className={`cf-btn gap-1 whitespace-nowrap px-1.5 py-1.5 text-xs lg:px-2.5 ${
                    drillFeedback && !drillCompleted ? 'cf-btn-primary' : ''
                  }`}
                >
                  <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Заново</span>
                </button>
              </div>
              <div className="cf-num text-center font-mono text-xs text-[var(--text-muted)] lg:ml-auto lg:text-right">
                Ход {ply} / {activeBranch?.movesUci.length ?? 0} · ошибок: {drillMistakes}
              </div>
            </div>
          )}

          {/* Mobile compact SRS drill feedback / grading on first screen */}
          {viewMode === 'drill' && (drillFeedback || drillCompleted) && (
            <div className="lg:hidden">
              {drillCompleted ? (
                <div className="space-y-2 rounded-2xl border border-[var(--accent-emerald)] bg-[var(--accent-emerald-soft)] p-3 text-xs">
                  <div className="font-bold text-[var(--accent-emerald)]">
                    Ветка пройдена ({drillMistakes === 0 ? 'без ошибок' : `ошибок: ${drillMistakes}`}) — оцените запоминание:
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button type="button" onClick={() => gradeCurrentBranchSrs(3)} className="cf-btn text-xs">
                      Трудно
                    </button>
                    <button type="button" onClick={() => gradeCurrentBranchSrs(4)} className="cf-btn cf-btn-primary text-xs">
                      Хорошо
                    </button>
                    <button type="button" onClick={() => gradeCurrentBranchSrs(5)} className="cf-btn text-xs">
                      Легко
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-[var(--accent-crimson)] bg-[var(--accent-crimson-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
                  {drillFeedback}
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
            <span>Ветки, план и каталог дебютов</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {/* RIGHT: Branches, Strategic Plans & SM-2 Grading */}
      <aside
        ref={detailsAsideRef}
        className="cf-card order-2 flex min-w-0 scroll-mt-14 flex-col gap-3.5 p-4 lg:order-3 lg:h-[676px] lg:overflow-y-auto"
      >
        {activeOp && activeBranch && (
          <>
            <div className="space-y-1.5 border-b border-[var(--border-subtle)] pb-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <BookOpen className="h-3.5 w-3.5 text-[var(--accent-primary)]" /> Ветки репертуара
              </div>
              <div className="space-y-1.5">
                {activeOp.branches.map((b) => {
                  const card = srsByRef.get(`${activeOp.id}::${b.id}`);
                  const isSel = b.id === activeBranch.id;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => setSelectedBranchId(b.id)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                        isSel
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] font-semibold'
                          : 'border-transparent bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <span className="truncate">{b.name}</span>
                      <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                        {card
                          ? isCardDue(card)
                            ? 'Повторить'
                            : formatIntervalRu(card.intervalDays)
                          : 'Новая'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Drill completion SRS SM-2 rating card */}
            {viewMode === 'drill' && drillCompleted && (
              <div className="space-y-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5">
                <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" /> Ветка пройдена (ошибок: {drillMistakes})!
                </div>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Оцените, насколько уверенно вы вспомнили ходы — SM-2 назначит оптимальный интервал:
                </p>
                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                  <button type="button" onClick={() => gradeCurrentBranchSrs(2)} className="cf-btn px-2 py-1.5 text-[11px] text-red-400">
                    Снова
                  </button>
                  <button type="button" onClick={() => gradeCurrentBranchSrs(3)} className="cf-btn px-2 py-1.5 text-[11px] text-amber-300">
                    Трудно
                  </button>
                  <button type="button" onClick={() => gradeCurrentBranchSrs(4)} className="cf-btn cf-btn-primary px-2 py-1.5 text-[11px]">
                    Хорошо
                  </button>
                  <button type="button" onClick={() => gradeCurrentBranchSrs(5)} className="cf-btn px-2 py-1.5 text-[11px] text-emerald-400">
                    Легко
                  </button>
                </div>
              </div>
            )}

            {drillFeedback && (
              <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                {drillFeedback}
              </div>
            )}

            {/* Move sequence chips */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Ходы ветки
              </div>
              <div className="font-chess flex flex-wrap gap-1 rounded-xl bg-[var(--bg-primary)] p-2.5 text-xs">
                {activeBranch.movesSan.map((san, idx) => {
                  const revealed = viewMode === 'study' || idx < ply;
                  const active = idx === ply - 1;
                  const num = idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}.` : '';
                  return (
                    <button
                      key={idx}
                      type="button"
                      disabled={viewMode === 'drill'}
                      onClick={() => setPly(idx + 1)}
                      className={`cf-num rounded px-1.5 py-0.5 font-semibold transition-colors ${
                        active
                          ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]'
                          : revealed
                            ? 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                            : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {num} {revealed ? formatSan(san, prefs.notation, idx % 2 === 0 ? 'w' : 'b') : '••'}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active move annotation if any */}
            {activeBranch.annotations?.[ply - 1] && (
              <div className="rounded-xl border border-[var(--accent-azure)] bg-[var(--accent-azure-soft)] p-3 text-xs leading-relaxed">
                {activeBranch.annotations[ply - 1]}
              </div>
            )}

            {/* Branch Plan & Trap Warning */}
            <div className="cf-elevated space-y-1.5 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
                План в миттельшпиле
              </div>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{activeBranch.plan}</p>
            </div>

            {activeBranch.trapNote && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>{activeBranch.trapNote}</span>
              </div>
            )}

            {/* Key Repertoire Ideas */}
            <div className="space-y-1.5 pt-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Ключевые идеи дебюта
              </div>
              <ul className="space-y-1 text-xs text-[var(--text-secondary)]">
                {activeOp.keyPlans.map((kp, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" />
                    <span>{kp}</span>
                  </li>
                ))}
              </ul>
            </div>

            {activeSrsCard && (
              <div className="mt-auto border-t border-[var(--border-subtle)] pt-2.5 font-mono text-[11px] text-[var(--text-muted)]">
                SRS: повторений {activeSrsCard.repetitions} · интервал {formatIntervalRu(activeSrsCard.intervalDays)} · EF {activeSrsCard.easeFactor}
              </div>
            )}
          </>
        )}
      </aside>

      {/* CUSTOM PGN REPERTOIRE MODAL */}
      <ModalDialog
        open={customModalOpen}
        title="Импорт своего дебютного репертуара (PGN → SRS)"
        onClose={() => setCustomModalOpen(false)}
      >
        <div className="space-y-3.5">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              Название репертуара
            </label>
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="Например: Мой гамбит Мора за белых"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm"
            />
          </div>

          <div>
            <div className="mb-1 text-xs font-medium text-[var(--text-secondary)]">За какой цвет учим</div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCustomSide('w')}
                className={`cf-btn text-xs ${customSide === 'w' ? 'cf-chip-active' : ''}`}
              >
                За белых
              </button>
              <button
                type="button"
                onClick={() => setCustomSide('b')}
                className={`cf-btn text-xs ${customSide === 'b' ? 'cf-chip-active' : ''}`}
              >
                За чёрных
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              PGN с одной или несколькими ветками
            </label>
            <textarea
              rows={6}
              value={customPgn}
              onChange={(e) => setCustomPgn(e.target.value)}
              placeholder="1. e4 c5 2. d4 cxd4 3. c3 dxc3 4. Nxc3 Nc6 5. Nf3 d6 6. Bc4"
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3 font-mono text-xs"
            />
          </div>

          {customError && (
            <div className="rounded-lg border border-red-500/35 bg-red-500/10 p-2.5 text-xs text-red-400">
              {customError}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCustomModalOpen(false)} className="cf-btn text-xs">
              Отмена
            </button>
            <button type="button" onClick={handleImportCustomRepertoire} className="cf-btn cf-btn-primary text-xs">
              Добавить в тренажёр SRS
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};
