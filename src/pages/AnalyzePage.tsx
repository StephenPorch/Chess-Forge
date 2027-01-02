import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  Bot,
  ChevronDown,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Crosshair,
  Download,
  Eye,
  Flame,
  FlipVertical2,
  Grid2x2,
  Layers,
  Loader2,
  MessageSquarePlus,
  Navigation,
  Plus,
  Search,
  ShieldAlert,
  Square as SquareIcon,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  BoardArrow,
  Color,
  EngineLine,
  GameRecord,
  PieceSymbol,
  Square,
  UserPreferences,
} from '../types/chess';
import { addMoveToGame, createEmptyGame, exportGameToPgn } from '../chess/pgnParser';
import { computeMaterialBalance, findHangingPieces, PIECE_NAME_RU } from '../chess/boardAnalysis';
import { detectGameEco, loadEcoDictionary, lookupEcoSync } from '../chess/eco';
import { analyzeFullGame, type GameAnalysisProgress } from '../engine/gameAnalyzer';
import { buildGroundedPositionPrompt } from '../engine/llmCoach';
import { stockfish } from '../engine/stockfishClient';
import { CLASSIFICATION_META, formatEval, formatSan } from '../utils/notation';
import { playChessSound } from '../utils/sound';
import { BottomSheet } from '../components/BottomSheet';
import { EvalBar } from '../components/EvalBar';
import { EvalChart } from '../components/EvalChart';
import { InteractiveBoard } from '../components/InteractiveBoard';
import { LlmCoachPanel } from '../components/LlmCoachPanel';
import { MoveTree } from '../components/MoveTree';

interface AnalyzePageProps {
  games: GameRecord[];
  activeGameId: string | null;
  prefs: UserPreferences;
  onSelectGame: (id: string) => void;
  onUpdateGame: (game: GameRecord) => void;
  onCreateGame: (game: GameRecord) => void;
  onDeleteGame: (id: string) => void;
  onOpenImport: () => void;
  onUpdateOverlays: (patch: Partial<UserPreferences['overlays']>) => void;
  onExportBlundersToTactics?: (game: GameRecord) => number;
  onRecordAnalysisXp?: () => void;
  onOpenSettings?: () => void;
}

const PIECE_UNICODE: Record<PieceSymbol, string> = {
  q: '♛',
  r: '♜',
  b: '♝',
  n: '♞',
  p: '♟',
  k: '♚',
};

export const AnalyzePage: React.FC<AnalyzePageProps> = ({
  games,
  activeGameId,
  prefs,
  onSelectGame,
  onUpdateGame,
  onCreateGame,
  onDeleteGame,
  onOpenImport,
  onUpdateOverlays,
  onExportBlundersToTactics,
  onRecordAnalysisXp,
  onOpenSettings,
}) => {
  const activeGame = useMemo(
    () => games.find((g) => g.id === activeGameId) ?? games[0] ?? null,
    [games, activeGameId]
  );

  const [currentNodeId, setCurrentNodeId] = useState<string>('n0');
  const [orientation, setOrientation] = useState<Color>('w');
  const [searchQuery, setSearchQuery] = useState('');
  const [liveEngineOn, setLiveEngineOn] = useState(true);
  const [engineLines, setEngineLines] = useState<EngineLine[]>([]);
  const [threatUci, setThreatUci] = useState<string | null>(null);
  const [engineBusy, setEngineBusy] = useState(false);

  const [batchProgress, setBatchProgress] = useState<GameAnalysisProgress | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeStripBtnRef = useRef<HTMLButtonElement | null>(null);
  const analysisAsideRef = useRef<HTMLElement | null>(null);

  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [llmOpen, setLlmOpen] = useState(false);
  const [layersSheetOpen, setLayersSheetOpen] = useState(false);
  const [copiedToast, setCopiedToast] = useState<string | null>(null);
  const [ecoLoaded, setEcoLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadEcoDictionary().then(() => {
      if (!cancelled) setEcoLoaded(true);
    });
    return () => {
      cancelled = true;
      batchAbortRef.current?.abort();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Reset node when switching game
  const prevGameIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeGame) return;
    let cancelled = false;
    if (prevGameIdRef.current !== activeGame.id) {
      prevGameIdRef.current = activeGame.id;
      setCurrentNodeId(activeGame.rootId);
      setEditingNote(false);
      if (!activeGame.eco && activeGame.mainlineIds.length > 1) {
        const snapshotGame = activeGame;
        detectGameEco(snapshotGame.nodes, snapshotGame.mainlineIds).then((eco) => {
          if (!cancelled && eco && prevGameIdRef.current === snapshotGame.id) {
            onUpdateGame({ ...snapshotGame, eco });
          }
        });
      }
    }
    return () => {
      cancelled = true;
    };
  }, [activeGame, onUpdateGame]);

  const handleSelectNode = useCallback((id: string) => {
    setCurrentNodeId(id);
  }, []);

  const currentNode = useMemo(() => {
    if (!activeGame) return null;
    return activeGame.nodes[currentNodeId] ?? activeGame.nodes[activeGame.rootId] ?? null;
  }, [activeGame, currentNodeId]);

  // Auto-scroll active move pill horizontally inside the single-line mobile move strip (without scrolling window)
  useEffect(() => {
    const el = activeStripBtnRef.current;
    const strip = el?.parentElement;
    if (!el || !strip) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const targetLeft = el.offsetLeft - strip.clientWidth / 2 + el.clientWidth / 2;
    strip.scrollTo({
      left: Math.max(0, targetLeft),
      behavior: reduced ? 'auto' : 'smooth',
    });
  }, [currentNodeId, activeGame?.id]);

  // Live ECO name for the current position (or fallback to game ECO)
  const currentEco = useMemo(() => {
    if (!activeGame || !currentNode || !ecoLoaded) return activeGame?.eco;
    let cur: typeof currentNode | undefined = currentNode;
    while (cur && cur.ply > 0) {
      const hit = lookupEcoSync(cur.fen, cur.ply);
      if (hit) return hit;
      cur = cur.parentId ? activeGame.nodes[cur.parentId] : undefined;
    }
    return activeGame.eco;
  }, [activeGame, currentNode, ecoLoaded]);

  // Live Stockfish MultiPV + Threat Arrow analysis for current FEN
  useEffect(() => {
    if (!currentNode || !liveEngineOn || batchProgress) {
      setEngineBusy(false);
      return;
    }

    const controller = new AbortController();
    setEngineBusy(true);
    setThreatUci(null);

    const timer = setTimeout(async () => {
      try {
        const res = await stockfish.analyzePosition(currentNode.fen, {
          depth: prefs.engineDepth,
          multiPv: prefs.engineMultiPv,
          signal: controller.signal,
          onUpdate: (lines) => {
            if (!controller.signal.aborted) setEngineLines(lines);
          },
        });
        if (!controller.signal.aborted) {
          setEngineLines(res.lines);
          if (prefs.overlays.showThreatArrow) {
            const threat = await stockfish.detectThreat(currentNode.fen, 8, controller.signal);
            if (!controller.signal.aborted) setThreatUci(threat);
          }
          setEngineBusy(false);
        }
      } catch {
        if (!controller.signal.aborted) setEngineBusy(false);
      }
    }, 120);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    currentNode?.fen,
    liveEngineOn,
    batchProgress,
    prefs.engineDepth,
    prefs.engineMultiPv,
    prefs.overlays.showThreatArrow,
  ]);

  // Navigation helpers
  const goPrev = useCallback(() => {
    if (!currentNode?.parentId) return;
    setCurrentNodeId(currentNode.parentId);
    playChessSound('move', prefs.overlays.soundEnabled);
  }, [currentNode, prefs.overlays.soundEnabled]);

  const goNext = useCallback(() => {
    if (!currentNode || currentNode.children.length === 0) return;
    const nextId = currentNode.children[0];
    setCurrentNodeId(nextId);
    const nextNode = activeGame?.nodes[nextId];
    if (nextNode) {
      const sound =
        nextNode.san.includes('#') || nextNode.san.includes('+')
          ? 'check'
          : nextNode.san.includes('x')
            ? 'capture'
            : nextNode.san.startsWith('O-O')
              ? 'castle'
              : 'move';
      playChessSound(sound, prefs.overlays.soundEnabled);
    }
  }, [currentNode, activeGame, prefs.overlays.soundEnabled]);

  const goStart = useCallback(() => {
    if (!activeGame) return;
    setCurrentNodeId(activeGame.rootId);
  }, [activeGame]);

  const goEnd = useCallback(() => {
    if (!activeGame || activeGame.mainlineIds.length === 0) return;
    setCurrentNodeId(activeGame.mainlineIds[activeGame.mainlineIds.length - 1]);
  }, [activeGame]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'Home') {
        e.preventDefault();
        goStart();
      } else if (e.key === 'End') {
        e.preventDefault();
        goEnd();
      } else if (e.key === 'f' || e.key === 'F') {
        setOrientation((o) => (o === 'w' ? 'b' : 'w'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goPrev, goNext, goStart, goEnd]);

  const handleBoardMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (!activeGame || !currentNode) return;
    const res = addMoveToGame(activeGame, currentNode.id, from, to, promotion);
    if (!res) {
      playChessSound('illegal', prefs.overlays.soundEnabled);
      return;
    }
    const movedNode = res.game.nodes[res.newNodeId];
    const sound =
      movedNode.san.includes('#') || movedNode.san.includes('+')
        ? 'check'
        : movedNode.promotion
          ? 'promote'
          : movedNode.san.includes('x')
            ? 'capture'
            : movedNode.san.startsWith('O-O')
              ? 'castle'
              : 'move';
    playChessSound(sound, prefs.overlays.soundEnabled);
    onUpdateGame(res.game);
    setCurrentNodeId(res.newNodeId);
  };

  const handleRunFullAnalysis = async () => {
    if (!activeGame) return;
    if (batchProgress) {
      batchAbortRef.current?.abort();
      setBatchProgress(null);
      return;
    }
    const controller = new AbortController();
    batchAbortRef.current = controller;
    setBatchProgress({ completed: 0, total: activeGame.mainlineIds.length, currentPly: 0 });
    try {
      const analyzed = await analyzeFullGame(activeGame, {
        depth: Math.min(prefs.engineDepth, 13),
        signal: controller.signal,
        onProgress: (p) => setBatchProgress(p),
      });
      onUpdateGame(analyzed);
      onRecordAnalysisXp?.();
      playChessSound('success', prefs.overlays.soundEnabled);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        console.error(err);
      }
    } finally {
      setBatchProgress(null);
      batchAbortRef.current = null;
    }
  };

  const handleSaveNote = () => {
    if (!activeGame || !currentNode) return;
    const updated: GameRecord = {
      ...activeGame,
      nodes: {
        ...activeGame.nodes,
        [currentNode.id]: { ...currentNode, comment: noteDraft.trim() || undefined },
      },
    };
    onUpdateGame(updated);
    setEditingNote(false);
  };

  const flashToast = (msg: string) => {
    setCopiedToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setCopiedToast(null);
    }, 2000);
  };

  const handleCopyFen = async () => {
    if (!currentNode) return;
    try {
      await navigator.clipboard.writeText(currentNode.fen);
      flashToast('FEN скопирован');
    } catch {
      flashToast('Нет доступа к буферу обмена');
    }
  };

  const handleDownloadPgn = () => {
    if (!activeGame) return;
    const pgn = exportGameToPgn(activeGame);
    const blob = new Blob([pgn], { type: 'application/x-chess-pgn;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeGame.title.replace(/[^a-zA-Zа-яА-Я0-9_-]+/g, '_')}.pgn`;
    a.click();
    URL.revokeObjectURL(url);
    flashToast('PGN сохранён');
  };

  const handleExportBlunders = () => {
    if (!activeGame || !onExportBlundersToTactics) return;
    const added = onExportBlundersToTactics(activeGame);
    flashToast(
      added > 0
        ? `В «Тактику» добавлено задач из ошибок: ${added}`
        : 'Все ошибки этой партии уже в задачах'
    );
  };

  // Compute displayed eval (prefer live engine if on & populated, else stored node eval)
  const topLive = liveEngineOn ? engineLines[0] : undefined;
  const displayEvalCp = topLive ? topLive.scoreCp : currentNode?.evalCp;
  const displayEvalMate = topLive ? topLive.scoreMate : currentNode?.evalMate;

  // Build visual arrows for the board
  const boardArrows = useMemo<BoardArrow[]>(() => {
    if (!currentNode) return [];
    const list: BoardArrow[] = [...currentNode.arrows];

    if (prefs.overlays.showBestArrow) {
      const bestUci = topLive?.pvUci[0] ?? currentNode.bestMoveUci;
      if (bestUci && bestUci.length >= 4) {
        try {
          const c = new Chess(currentNode.fen);
          const legal = c.move({
            from: bestUci.slice(0, 2),
            to: bestUci.slice(2, 4),
            promotion: bestUci[4],
          });
          if (legal) {
            list.push({
              from: bestUci.slice(0, 2) as Square,
              to: bestUci.slice(2, 4) as Square,
              kind: 'best',
            });
          }
        } catch {
          // ignore
        }
      }
    }

    if (prefs.overlays.showThreatArrow && threatUci && threatUci.length >= 4) {
      list.push({
        from: threatUci.slice(0, 2) as Square,
        to: threatUci.slice(2, 4) as Square,
        kind: 'threat',
      });
    }

    return list;
  }, [currentNode, topLive, threatUci, prefs.overlays.showBestArrow, prefs.overlays.showThreatArrow]);

  const currentTurn = useMemo<Color>(() => {
    if (!currentNode) return 'w';
    const parts = currentNode.fen.split(' ');
    return parts[1] === 'b' ? 'b' : 'w';
  }, [currentNode?.fen]);

  const material = useMemo(
    () => (currentNode ? computeMaterialBalance(currentNode.fen) : null),
    [currentNode?.fen]
  );

  const hangingNow = useMemo(() => {
    if (!currentNode || !prefs.overlays.showHangingPieces) return [];
    try {
      return findHangingPieces(currentNode.fen);
    } catch {
      return [];
    }
  }, [currentNode?.fen, prefs.overlays.showHangingPieces]);

  const summaryStats = useMemo(() => {
    if (!activeGame?.analyzed) return null;
    const count = (color: Color, cls: string) =>
      activeGame.mainlineIds
        .slice(1)
        .map((id) => activeGame.nodes[id])
        .filter((n) => n?.color === color && n.classification === cls).length;
    return {
      wBlunders: count('w', 'blunder'),
      wMistakes: count('w', 'mistake'),
      wInacc: count('w', 'inaccuracy'),
      bBlunders: count('b', 'blunder'),
      bMistakes: count('b', 'mistake'),
      bInacc: count('b', 'inaccuracy'),
    };
  }, [activeGame]);

  const hasExportableErrors = Boolean(
    onExportBlundersToTactics &&
      summaryStats &&
      summaryStats.wBlunders + summaryStats.bBlunders + summaryStats.wMistakes + summaryStats.bMistakes > 0
  );

  const filteredGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return games;
    return games.filter(
      (g) =>
        g.title.toLowerCase().includes(q) ||
        g.white.toLowerCase().includes(q) ||
        g.black.toLowerCase().includes(q) ||
        g.eco?.code.toLowerCase().includes(q) ||
        g.eco?.name.toLowerCase().includes(q) ||
        g.eco?.ruName?.toLowerCase().includes(q)
    );
  }, [games, searchQuery]);

  // Active layer count badge for mobile "Слои" button
  const activeLayersCount =
    (prefs.overlays.showBestArrow ? 1 : 0) +
    (prefs.overlays.showThreatArrow ? 1 : 0) +
    (prefs.overlays.showHangingPieces ? 1 : 0) +
    (prefs.overlays.showControlHeatmap ? 1 : 0) +
    (prefs.overlays.showEvalBar ? 1 : 0);

  if (!activeGame || !currentNode) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
        <h2 className="font-display text-xl font-semibold">Библиотека партий пуста</h2>
        <p className="max-w-md text-sm text-[var(--text-secondary)]">
          Загрузите .pgn файл, вставьте ходы текстом или подтяните партии с Lichess / Chess.com.
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={onOpenImport} className="cf-btn cf-btn-primary">
            <Upload className="h-4 w-4" />
            Импортировать PGN
          </button>
          <button
            type="button"
            onClick={() => onCreateGame(createEmptyGame())}
            className="cf-btn"
          >
            <Plus className="h-4 w-4" />
            Чистая доска
          </button>
        </div>
      </div>
    );
  }

  const topSide: Color = orientation === 'w' ? 'b' : 'w';
  const bottomSide: Color = orientation;

  const renderPlayerBar = (side: Color) => {
    const name = side === 'w' ? activeGame.white : activeGame.black;
    const elo = side === 'w' ? activeGame.whiteElo : activeGame.blackElo;
    const acc = side === 'w' ? activeGame.whiteAccuracy : activeGame.blackAccuracy;
    const captured = side === 'w' ? material?.capturedByWhite ?? [] : material?.capturedByBlack ?? [];
    const advantage = material ? (side === 'w' ? material.diff : -material.diff) : 0;

    return (
      <div className="flex items-center justify-between gap-2 px-1 py-1 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-3 w-3 shrink-0 rounded-sm border ${
              side === 'w' ? 'border-slate-500 bg-[#f4f1ea]' : 'border-slate-500 bg-[#1c2028]'
            }`}
          />
          <span className="truncate font-semibold">{name}</span>
          {elo && <span className="cf-num font-mono text-[11px] text-[var(--text-muted)]">({elo})</span>}
          <div className="hidden items-center gap-0.5 text-[13px] text-[var(--text-muted)] sm:flex">
            {captured.slice(0, 10).map((p, i) => (
              <span key={`${p}-${i}`} className="-mr-0.5">
                {PIECE_UNICODE[p]}
              </span>
            ))}
            {advantage > 0 && (
              <span className="cf-num ml-1 font-mono text-[11px] font-bold text-[var(--accent-emerald)]">
                +{advantage}
              </span>
            )}
          </div>
        </div>
        {acc !== undefined && (
          <span className="cf-num shrink-0 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-primary)]">
            {acc}%
          </span>
        )}
      </div>
    );
  };

  // Compact mobile PV text
  const mobilePvText = topLive
    ? topLive.pvSan
        .slice(0, 6)
        .map((san, idx) => {
          const plyColor: Color = idx % 2 === 0 ? currentTurn : currentTurn === 'w' ? 'b' : 'w';
          return formatSan(san, prefs.notation, plyColor);
        })
        .join(' ')
    : '';

  const mobileNoteLine =
    currentNode.explanation ??
    currentNode.comment ??
    (currentEco ? `${currentEco.code} ${currentEco.ruName ?? currentEco.name}` : activeGame.title);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 px-2.5 py-2 sm:p-4 lg:grid-cols-[268px_minmax(0,1fr)_372px] lg:gap-5 lg:p-5">
      {/* LEFT: Games Library */}
      <aside className="cf-card order-3 flex max-h-[320px] min-w-0 flex-col overflow-hidden lg:order-1 lg:max-h-[calc(100dvh-5.75rem)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-3">
          <span className="text-xs font-bold text-[var(--text-secondary)]">
            Партии ({games.length})
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onCreateGame(createEmptyGame())}
              className="cf-btn cf-btn-ghost cf-btn-compact px-2"
              title="Новая чистая партия"
              aria-label="Новая чистая партия"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onOpenImport}
              className="cf-btn cf-btn-compact px-2.5 text-xs"
            >
              <Upload className="h-3.5 w-3.5" />
              Импорт
            </button>
          </div>
        </div>

        <div className="border-b border-[var(--border-subtle)] p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Поиск игрока или дебюта..."
              className="min-h-[38px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] py-1.5 pl-8 pr-2.5 text-xs outline-none focus:border-[var(--accent-primary)]"
            />
          </div>
        </div>

        <div className="cf-scroll flex-1 space-y-1 p-2">
          {filteredGames.map((g) => {
            const isSel = g.id === activeGame.id;
            return (
              <div
                key={g.id}
                className={`group flex items-start justify-between gap-1 rounded-xl transition ${
                  isSel
                    ? 'bg-[var(--accent-primary-soft)] ring-1 ring-inset ring-[var(--accent-primary)]'
                    : 'hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectGame(g.id)}
                  className="min-h-[48px] min-w-0 flex-1 px-2.5 py-2 text-left"
                >
                  <div className="truncate text-xs font-semibold">{g.title}</div>
                  <div className="cf-num mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="font-mono font-semibold text-[var(--text-secondary)]">
                      {g.result}
                    </span>
                    {g.eco && <span className="font-mono text-[var(--accent-primary)]">{g.eco.code}</span>}
                    <span>{Math.max(0, Math.ceil((g.mainlineIds.length - 1) / 2))} ход.</span>
                  </div>
                  {g.analyzed && (
                    <div className="cf-num mt-0.5 font-mono text-[10px] text-[var(--accent-emerald)]">
                      Б {g.whiteAccuracy}% / Ч {g.blackAccuracy}%
                    </div>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteGame(g.id)}
                  className="m-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] opacity-0 transition hover:bg-[var(--accent-crimson-soft)] hover:text-[var(--accent-crimson)] focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
                  aria-label={`Удалить партию ${g.title}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      {/* CENTER: Mobile One-Screen Strip + Board + Compact SF19 + 4 Thumb Buttons | Desktop Full Studio */}
      <section className="cf-mobile-stage order-1 flex min-w-0 flex-col items-center justify-start lg:order-2">
        <div className="flex w-full min-w-0 max-w-[min(100%,636px)] flex-1 flex-col space-y-2">
          {/* Mobile Single-Line Scrollable Move Strip (< 1024px) */}
          <div
            className="cf-hscroll flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 lg:hidden"
            role="navigation"
            aria-label="Лента ходов партии"
          >
            {activeGame.mainlineIds.map((nid, idx) => {
              const node = activeGame.nodes[nid];
              if (!node) return null;
              const active = nid === currentNode.id;
              const cls = node.classification ? CLASSIFICATION_META[node.classification] : undefined;
              const label =
                idx === 0
                  ? 'Начало'
                  : `${node.color === 'w' ? `${node.moveNumber}. ` : ''}${formatSan(
                      node.san,
                      prefs.notation,
                      node.color
                    )}`;
              return (
                <button
                  key={nid}
                  ref={active ? activeStripBtnRef : null}
                  type="button"
                  aria-current={active ? 'step' : undefined}
                  onClick={() => handleSelectNode(nid)}
                  className={`font-chess cf-num inline-flex min-h-[30px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <span>{label}</span>
                  {cls && cls.symbol !== '·' && cls.symbol !== '✓' && (
                    <span className="font-extrabold" style={{ color: cls.color }}>
                      {cls.symbol}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Desktop Top Player Bar */}
          <div className={`hidden lg:block ${prefs.overlays.showEvalBar ? 'pl-9' : ''}`}>
            {renderPlayerBar(topSide)}
          </div>

          {/* EvalBar + Board */}
          <div className="flex items-stretch gap-1.5 lg:gap-2">
            {prefs.overlays.showEvalBar && (
              <EvalBar
                evalCp={displayEvalCp}
                evalMate={displayEvalMate}
                orientation={orientation}
                depth={topLive?.depth}
              />
            )}

            <div className="min-w-0 flex-1">
              <InteractiveBoard
                fen={currentNode.fen}
                orientation={orientation}
                interactive
                keepAwake={Boolean(currentNode)}
                lastMove={
                  currentNode.from && currentNode.to
                    ? { from: currentNode.from, to: currentNode.to }
                    : undefined
                }
                lastMoveClassification={currentNode.classification}
                arrows={boardArrows}
                circles={currentNode.circles}
                overlays={prefs.overlays}
                onMove={handleBoardMove}
              />
            </div>
          </div>

          {/* Desktop Bottom Player Bar */}
          <div className={`hidden lg:block ${prefs.overlays.showEvalBar ? 'pl-9' : ''}`}>
            {renderPlayerBar(bottomSide)}
          </div>

          {/* Mobile Compact Stockfish 19 Strip (< 1024px) */}
          <div className="min-h-[58px] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 lg:hidden">
            <div className="flex items-center gap-2 font-mono text-xs">
              <span className="cf-num min-w-[46px] shrink-0 rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-center font-bold text-[var(--accent-primary)]">
                {formatEval(displayEvalCp, displayEvalMate)}
              </span>
              <span className="cf-num min-w-[26px] shrink-0 text-[10.5px] font-semibold text-[var(--text-muted)]">
                {topLive ? `d${topLive.depth}` : 'SF'}
              </span>
              <span className="font-chess min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]">
                {batchProgress
                  ? `Анализ партии: ${batchProgress.completed}/${batchProgress.total}...`
                  : liveEngineOn
                    ? mobilePvText || 'Расчёт вариантов...'
                    : 'Движок на паузе'}
              </span>
              {engineBusy && (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-primary)]" />
              )}
            </div>
            <div className="mt-1 truncate text-[11.5px] text-[var(--text-secondary)]">
              {mobileNoteLine}
            </div>
          </div>

          {/* Mobile Single Action Row: 4 Buttons >= 44px (< 1024px) */}
          <div className="grid grid-cols-[1fr_1fr_1.25fr_1.35fr] gap-1.5 lg:hidden">
            <button
              type="button"
              onClick={goPrev}
              disabled={!currentNode.parentId}
              className="cf-btn cf-btn-touch px-0"
              aria-label="Предыдущий ход"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={goNext}
              disabled={currentNode.children.length === 0}
              className="cf-btn cf-btn-touch px-0"
              aria-label="Следующий ход"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => setLayersSheetOpen(true)}
              className="cf-btn cf-btn-touch gap-1 px-2 text-xs"
            >
              <Layers className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Слои</span>
            </button>
            {hasExportableErrors ? (
              <button
                type="button"
                onClick={handleExportBlunders}
                className="cf-btn cf-btn-primary cf-btn-touch gap-1 px-2 text-xs"
              >
                <Crosshair className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">В задачи</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleRunFullAnalysis}
                className={`cf-btn cf-btn-touch gap-1 px-2 text-xs ${
                  batchProgress
                    ? 'border-[var(--accent-crimson)] text-[var(--accent-crimson)]'
                    : 'cf-btn-primary'
                }`}
              >
                {batchProgress ? (
                  <>
                    <SquareIcon className="h-3 w-3 shrink-0 fill-current" />
                    <span className="cf-num truncate">
                      {batchProgress.completed}/{batchProgress.total}
                    </span>
                  </>
                ) : (
                  <>
                    <Cpu className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Разбор</span>
                  </>
                )}
              </button>
            )}
          </div>

          {/* Desktop Transport & Board Actions (>= 1024px) */}
          <div
            className={`hidden items-center justify-between gap-2 lg:flex ${
              prefs.overlays.showEvalBar ? 'pl-9' : ''
            }`}
          >
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={goStart}
                className="cf-btn cf-btn-compact px-2"
                title="В начало (Home)"
                aria-label="В начало партии"
              >
                <ChevronFirst className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={goPrev}
                className="cf-btn cf-btn-compact px-2.5"
                title="Назад (←)"
                aria-label="Предыдущий ход"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={goNext}
                className="cf-btn cf-btn-compact px-2.5"
                title="Вперёд (→)"
                aria-label="Следующий ход"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={goEnd}
                className="cf-btn cf-btn-compact px-2"
                title="В конец (End)"
                aria-label="В конец партии"
              >
                <ChevronLast className="h-4 w-4" />
              </button>
            </div>

            <div className="ml-auto flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
                className="cf-btn cf-btn-compact whitespace-nowrap text-xs"
                title="Перевернуть доску (F)"
              >
                <FlipVertical2 className="h-3.5 w-3.5" />
                Поворот
              </button>
              <button
                type="button"
                onClick={handleCopyFen}
                className="cf-btn cf-btn-compact whitespace-nowrap text-xs"
              >
                <Copy className="h-3.5 w-3.5" />
                FEN
              </button>
              <button
                type="button"
                onClick={handleDownloadPgn}
                className="cf-btn cf-btn-compact whitespace-nowrap text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                PGN
              </button>
            </div>
          </div>

          {/* Desktop Visual Layers Toggle Strip (>= 1024px) */}
          <div
            className={`${
              prefs.overlays.showEvalBar ? 'ml-9' : ''
            } hidden flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 lg:flex`}
          >
            <span
              className="mr-0.5 flex items-center gap-1 text-[11px] font-semibold text-[var(--text-muted)]"
              title="Переключаемые слои на доске"
            >
              <Eye className="h-3.5 w-3.5" />
            </span>
            <button
              type="button"
              aria-pressed={prefs.overlays.showBestArrow}
              onClick={() => onUpdateOverlays({ showBestArrow: !prefs.overlays.showBestArrow })}
              className={`cf-btn cf-btn-compact text-[11px] ${prefs.overlays.showBestArrow ? 'cf-chip-active' : ''}`}
            >
              <Navigation className="h-3 w-3" /> Лучший
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.showThreatArrow}
              onClick={() => onUpdateOverlays({ showThreatArrow: !prefs.overlays.showThreatArrow })}
              className={`cf-btn cf-btn-compact text-[11px] ${prefs.overlays.showThreatArrow ? 'cf-chip-active' : ''}`}
            >
              <Flame className="h-3 w-3" /> Угроза
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.showHangingPieces}
              onClick={() =>
                onUpdateOverlays({ showHangingPieces: !prefs.overlays.showHangingPieces })
              }
              className={`cf-btn cf-btn-compact text-[11px] ${prefs.overlays.showHangingPieces ? 'cf-chip-active' : ''}`}
            >
              <ShieldAlert className="h-3 w-3" /> Висящие
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.showControlHeatmap}
              onClick={() =>
                onUpdateOverlays({ showControlHeatmap: !prefs.overlays.showControlHeatmap })
              }
              className={`cf-btn cf-btn-compact text-[11px] ${prefs.overlays.showControlHeatmap ? 'cf-chip-active' : ''}`}
            >
              <Grid2x2 className="h-3 w-3" /> Контроль
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.showEvalBar}
              onClick={() => onUpdateOverlays({ showEvalBar: !prefs.overlays.showEvalBar })}
              className={`cf-btn cf-btn-compact text-[11px] ${prefs.overlays.showEvalBar ? 'cf-chip-active' : ''}`}
            >
              Шкала
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.soundEnabled}
              aria-label={
                prefs.overlays.soundEnabled ? 'Выключить звуки доски' : 'Включить звуки доски'
              }
              onClick={() => onUpdateOverlays({ soundEnabled: !prefs.overlays.soundEnabled })}
              className="cf-btn cf-btn-compact ml-auto px-2 text-[11px]"
              title="Звуки доски"
            >
              {prefs.overlays.soundEnabled ? (
                <Volume2 className="h-3.5 w-3.5" />
              ) : (
                <VolumeX className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {copiedToast && (
            <div className="text-center text-xs font-semibold text-[var(--accent-emerald)]">
              {copiedToast}
            </div>
          )}

          <button
            type="button"
            onClick={() =>
              analysisAsideRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            className="mt-auto flex w-full items-center justify-center gap-1 pt-2 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)] lg:hidden"
          >
            <span>График оценки, дерево ходов и партии</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {/* RIGHT: Engine Lines, EvalChart, Offline Explainer & MoveTree */}
      <aside
        ref={analysisAsideRef}
        className="cf-card order-2 flex min-w-0 scroll-mt-14 flex-col overflow-hidden lg:order-3 lg:max-h-[calc(100dvh-5.75rem)]"
      >
        {/* ECO & Full-Game Analyze Header */}
        <div className="space-y-3 border-b border-[var(--border-subtle)] p-3.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              {currentEco ? (
                <>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[var(--accent-primary)]">
                      {currentEco.code}
                    </span>
                    <span className="truncate text-xs font-semibold">
                      {currentEco.ruName ?? currentEco.name}
                    </span>
                  </div>
                  {currentEco.ruName && (
                    <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                      {currentEco.name}
                    </div>
                  )}
                </>
              ) : (
                <div className="text-xs font-semibold text-[var(--text-secondary)]">
                  {activeGame.event}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleRunFullAnalysis}
              className={`cf-btn cf-btn-compact shrink-0 px-2.5 text-xs ${
                batchProgress
                  ? 'border-[var(--accent-crimson)] text-[var(--accent-crimson)]'
                  : 'cf-btn-primary'
              }`}
            >
              {batchProgress ? (
                <>
                  <SquareIcon className="h-3 w-3 fill-current" />
                  <span className="cf-num">
                    Стоп ({batchProgress.completed}/{batchProgress.total})
                  </span>
                </>
              ) : (
                <>
                  <Cpu className="h-3.5 w-3.5" />
                  {activeGame.analyzed ? 'Пересчитать' : 'Анализ партии'}
                </>
              )}
            </button>
          </div>

          {batchProgress && (
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className="h-full bg-[var(--accent-primary)] transition-[width] duration-200"
                style={{
                  width: `${(batchProgress.completed / Math.max(1, batchProgress.total)) * 100}%`,
                }}
              />
            </div>
          )}

          {/* Eval Chart */}
          <EvalChart
            game={activeGame}
            currentNodeId={currentNode.id}
            onSelectNode={handleSelectNode}
          />

          {/* Compact Accuracy & Mistakes Strip */}
          {summaryStats && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 gap-2 text-[11px] sm:grid-cols-2">
                <div className="cf-elevated flex items-center justify-between px-2.5 py-1.5">
                  <span className="cf-num font-semibold">Белые {activeGame.whiteAccuracy}%</span>
                  <span className="cf-num font-mono text-[var(--text-muted)]">
                    <span className="text-[var(--accent-crimson)]">{summaryStats.wBlunders}??</span>{' '}
                    <span className="text-[var(--accent-streak)]">{summaryStats.wMistakes}?</span>{' '}
                    <span className="text-yellow-400">{summaryStats.wInacc}?!</span>
                  </span>
                </div>
                <div className="cf-elevated flex items-center justify-between px-2.5 py-1.5">
                  <span className="cf-num font-semibold">Чёрные {activeGame.blackAccuracy}%</span>
                  <span className="cf-num font-mono text-[var(--text-muted)]">
                    <span className="text-[var(--accent-crimson)]">{summaryStats.bBlunders}??</span>{' '}
                    <span className="text-[var(--accent-streak)]">{summaryStats.bMistakes}?</span>{' '}
                    <span className="text-yellow-400">{summaryStats.bInacc}?!</span>
                  </span>
                </div>
              </div>
              {hasExportableErrors && (
                <button
                  type="button"
                  onClick={handleExportBlunders}
                  className="cf-btn w-full text-xs"
                >
                  <Crosshair className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  Конвертировать зевки в личные задачи
                </button>
              )}
            </div>
          )}
        </div>

        {/* Live Stockfish MultiPV Panel */}
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-muted)]">
              <Cpu className="h-3.5 w-3.5 text-[var(--accent-emerald)]" />
              <span>Stockfish 19</span>
              {liveEngineOn && topLive && (
                <span className="cf-num font-mono text-[10.5px] text-[var(--text-secondary)]">
                  d{topLive.depth}
                </span>
              )}
              {engineBusy && (
                <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-primary)]" />
              )}
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={liveEngineOn}
                onChange={(e) => setLiveEngineOn(e.target.checked)}
              />
              <span>Живой расчёт</span>
            </label>
          </div>

          {liveEngineOn ? (
            <div className="min-h-[84px] space-y-1">
              {engineLines.length === 0 ? (
                <div className="text-[11px] text-[var(--text-muted)]">Расчёт вариантов...</div>
              ) : (
                engineLines.map((line) => (
                  <div
                    key={line.multipv}
                    className="flex items-baseline gap-2 rounded-lg bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  >
                    <span className="cf-num w-11 shrink-0 font-mono text-[11px] font-bold text-[var(--accent-primary)]">
                      {formatEval(line.scoreCp, line.scoreMate)}
                    </span>
                    <div className="font-chess min-w-0 flex-1 truncate text-[12px] text-[var(--text-secondary)]">
                      {line.pvSan.slice(0, 7).map((san, idx) => {
                        const plyColor: Color =
                          idx % 2 === 0 ? currentTurn : currentTurn === 'w' ? 'b' : 'w';
                        return (
                          <span key={idx} className="mr-1">
                            {formatSan(san, prefs.notation, plyColor)}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="text-[11px] text-[var(--text-muted)]">Движок на паузе</div>
          )}
        </div>

        {/* Offline Explainer + Hanging Pieces Alert */}
        {(currentNode.explanation || hangingNow.length > 0) && (
          <div className="space-y-1.5 border-b border-[var(--border-subtle)] px-3 py-2.5 text-xs">
            {currentNode.explanation && (
              <div className="rounded-xl bg-[var(--bg-elevated)] p-2.5">
                <div className="mb-1 flex flex-wrap items-center gap-1.5">
                  {currentNode.classification && (
                    <span
                      className="rounded px-1.5 py-0.5 text-[11px] font-bold"
                      style={{
                        color: CLASSIFICATION_META[currentNode.classification]?.color,
                        backgroundColor: CLASSIFICATION_META[currentNode.classification]?.bg,
                      }}
                    >
                      {CLASSIFICATION_META[currentNode.classification]?.symbol}{' '}
                      {CLASSIFICATION_META[currentNode.classification]?.label}
                    </span>
                  )}
                  {currentNode.motifs?.map((m) => (
                    <span
                      key={m}
                      className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                    >
                      {m}
                    </span>
                  ))}
                </div>
                <p className="leading-snug text-[var(--text-primary)]">{currentNode.explanation}</p>
              </div>
            )}

            {hangingNow.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-[var(--accent-crimson-soft)] px-2.5 py-1.5 text-[11px] text-[var(--accent-crimson)]">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                <span className="font-semibold">Под боем:</span>
                {hangingNow.slice(0, 4).map((h) => (
                  <span
                    key={h.square}
                    className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[var(--text-primary)]"
                  >
                    {h.color === 'w' ? 'Б' : 'Ч'} {PIECE_NAME_RU[h.type]} {h.square}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Move Tree & Notes */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2">
          <span
            className="truncate text-xs font-bold text-[var(--text-secondary)]"
            title="ПКМ на доске рисует стрелки и круги"
          >
            Дерево ходов
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setLlmOpen((v) => !v)}
              className={`cf-btn cf-btn-ghost cf-btn-compact shrink-0 whitespace-nowrap text-[11px] ${
                llmOpen ? 'cf-chip-active' : ''
              }`}
              title="Спросить BYOK ИИ-тренера по текущей позиции"
            >
              <Bot className="h-3.5 w-3.5" />
              ИИ-тренер
            </button>
            <button
              type="button"
              onClick={() => {
                setNoteDraft(currentNode.comment ?? '');
                setEditingNote((v) => !v);
              }}
              className="cf-btn cf-btn-ghost cf-btn-compact shrink-0 whitespace-nowrap text-[11px]"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              Заметка
            </button>
          </div>
        </div>

        {llmOpen && (
          <div className="border-b border-[var(--border-subtle)] p-2.5">
            <LlmCoachPanel
              title="ИИ-тренер по позиции"
              quickPrompts={[
                'Объясни главный план',
                'Почему этот ход неточен?',
                'Какова угроза соперника?',
              ]}
              buildPrompt={(q) =>
                buildGroundedPositionPrompt({
                  game: activeGame,
                  node: currentNode,
                  liveLines: engineLines,
                  question: q,
                })
              }
              onOpenSettings={() => onOpenSettings?.()}
            />
          </div>
        )}

        {editingNote && (
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-2.5">
            <textarea
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              rows={2}
              placeholder="Комментарий к текущему ходу (сохраняется в PGN)..."
              className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-2 text-xs outline-none focus:border-[var(--accent-primary)]"
            />
            <div className="mt-1.5 flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setEditingNote(false)}
                className="cf-btn cf-btn-compact text-xs"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleSaveNote}
                className="cf-btn cf-btn-primary cf-btn-compact text-xs"
              >
                Сохранить
              </button>
            </div>
          </div>
        )}

        <div className="cf-scroll max-h-[320px] flex-1 p-3 lg:max-h-none">
          <MoveTree
            game={activeGame}
            currentNodeId={currentNode.id}
            notation={prefs.notation}
            onSelectNode={handleSelectNode}
          />
        </div>
      </aside>

      {/* Mobile Bottom Sheet "Слои и действия" */}
      <BottomSheet
        open={layersSheetOpen}
        title={`Слои доски (${activeLayersCount}/5) и действия`}
        onClose={() => setLayersSheetOpen(false)}
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                {
                  key: 'showBestArrow',
                  label: 'Лучший ход',
                  icon: Navigation,
                  on: prefs.overlays.showBestArrow,
                },
                {
                  key: 'showThreatArrow',
                  label: 'Угроза соперника',
                  icon: Flame,
                  on: prefs.overlays.showThreatArrow,
                },
                {
                  key: 'showHangingPieces',
                  label: 'Висящие фигуры',
                  icon: ShieldAlert,
                  on: prefs.overlays.showHangingPieces,
                },
                {
                  key: 'showControlHeatmap',
                  label: 'Карта контроля',
                  icon: Grid2x2,
                  on: prefs.overlays.showControlHeatmap,
                },
                {
                  key: 'showEvalBar',
                  label: 'Шкала EvalBar',
                  icon: Eye,
                  on: prefs.overlays.showEvalBar,
                },
                {
                  key: 'soundEnabled',
                  label: 'Звуки доски',
                  icon: prefs.overlays.soundEnabled ? Volume2 : VolumeX,
                  on: prefs.overlays.soundEnabled,
                },
              ] as const
            ).map(({ key, label, icon: Icon, on }) => (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => onUpdateOverlays({ [key]: !on })}
                className={`flex min-h-[48px] items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                  on
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>

          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="text-xs font-semibold text-[var(--text-muted)]">Действия с партией</div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setOrientation((o) => (o === 'w' ? 'b' : 'w'));
                  setLayersSheetOpen(false);
                }}
                className="cf-btn cf-btn-touch justify-start text-xs"
              >
                <FlipVertical2 className="h-4 w-4" />
                Повернуть доску
              </button>
              <button
                type="button"
                onClick={() => {
                  handleCopyFen();
                  setLayersSheetOpen(false);
                }}
                className="cf-btn cf-btn-touch justify-start text-xs"
              >
                <Copy className="h-4 w-4" />
                Копировать FEN
              </button>
              <button
                type="button"
                onClick={() => {
                  handleDownloadPgn();
                  setLayersSheetOpen(false);
                }}
                className="cf-btn cf-btn-touch justify-start text-xs"
              >
                <Download className="h-4 w-4" />
                Скачать PGN
              </button>
              <button
                type="button"
                onClick={() => {
                  setLayersSheetOpen(false);
                  handleRunFullAnalysis();
                }}
                className="cf-btn cf-btn-touch justify-start text-xs"
              >
                <Cpu className="h-4 w-4" />
                {activeGame.analyzed ? 'Пересчитать SF19' : 'Анализ партии'}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  goStart();
                  setLayersSheetOpen(false);
                }}
                className="cf-btn cf-btn-touch text-xs"
              >
                <ChevronFirst className="h-4 w-4" />
                В начало
              </button>
              <button
                type="button"
                onClick={() => {
                  goEnd();
                  setLayersSheetOpen(false);
                }}
                className="cf-btn cf-btn-touch text-xs"
              >
                <ChevronLast className="h-4 w-4" />
                В конец
              </button>
            </div>
          </div>
        </div>
      </BottomSheet>
    </div>
  );
};
