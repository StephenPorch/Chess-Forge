import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  Bot,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  Eye,
  Flame,
  FlipVertical2,
  Grid2x2,
  Loader2,
  MessageSquarePlus,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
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
import { stockfish } from '../engine/stockfishClient';
import { CLASSIFICATION_META, formatEval, formatSan } from '../utils/notation';
import { playChessSound } from '../utils/sound';
import { EvalBar } from '../components/EvalBar';
import { EvalChart } from '../components/EvalChart';
import { InteractiveBoard } from '../components/InteractiveBoard';
import { LlmCoachPanel } from '../components/LlmCoachPanel';
import { MoveTree } from '../components/MoveTree';
import { buildGroundedPositionPrompt } from '../engine/llmCoach';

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

  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [llmOpen, setLlmOpen] = useState(false);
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
      // Enrich ECO lazily if missing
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

  // Live ECO name for the current position (or fallback to game ECO)
  const currentEco = useMemo(() => {
    if (!activeGame || !currentNode || !ecoLoaded) return activeGame?.eco;
    // Walk up from currentNode to find deepest named opening on this path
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
      const sound = nextNode.san.includes('#') || nextNode.san.includes('+')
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
    const sound = movedNode.san.includes('#') || movedNode.san.includes('+')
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
    }, 1800);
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
        // Verify bestUci is legal in current position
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

  // Classification counts for analyzed game summary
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

  if (!activeGame || !currentNode) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
        <h2 className="text-xl font-semibold">Библиотека партий пуста</h2>
        <p className="max-w-md text-sm text-[var(--text-muted)]">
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
          {elo && <span className="font-mono text-[11px] text-[var(--text-muted)]">({elo})</span>}
          <div className="hidden items-center gap-0.5 text-[13px] text-[var(--text-muted)] sm:flex">
            {captured.slice(0, 10).map((p, i) => (
              <span key={`${p}-${i}`} className="-mr-0.5">
                {PIECE_UNICODE[p]}
              </span>
            ))}
            {advantage > 0 && (
              <span className="ml-1 font-mono text-[11px] font-bold text-[var(--accent-emerald)]">
                +{advantage}
              </span>
            )}
          </div>
        </div>
        {acc !== undefined && (
          <span className="shrink-0 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-primary)]">
            Точность {acc}%
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-3 sm:p-4 lg:grid-cols-[268px_minmax(0,1fr)_372px] lg:gap-5 lg:p-5">
      {/* LEFT: Games Library */}
      <aside className="cf-card order-3 flex max-h-[320px] min-w-0 flex-col overflow-hidden lg:order-1 lg:max-h-[calc(100dvh-5.75rem)]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Партии ({games.length})
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onCreateGame(createEmptyGame())}
              className="cf-btn cf-btn-ghost p-1.5"
              title="Новая чистая партия"
              aria-label="Новая чистая партия"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onOpenImport}
              className="cf-btn cf-btn-primary px-2 py-1 text-xs"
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
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] py-1.5 pl-8 pr-2.5 text-xs outline-none focus:border-[var(--accent-primary)]"
            />
          </div>
        </div>

        <div className="cf-scroll flex-1 space-y-1 p-2">
          {filteredGames.map((g) => {
            const isSel = g.id === activeGame.id;
            return (
              <div
                key={g.id}
                className={`group flex items-start justify-between gap-1 rounded-lg border transition ${
                  isSel
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                    : 'border-transparent hover:bg-[var(--bg-elevated)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectGame(g.id)}
                  className="min-w-0 flex-1 p-2.5 text-left"
                >
                  <div className="truncate text-xs font-semibold">{g.title}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <span className="font-mono font-semibold text-[var(--text-secondary)]">
                      {g.result}
                    </span>
                    {g.eco && <span className="font-mono text-[var(--accent-primary)]">{g.eco.code}</span>}
                    <span>{Math.max(0, Math.ceil((g.mainlineIds.length - 1) / 2))} ход.</span>
                  </div>
                  {g.analyzed && (
                    <div className="mt-1 font-mono text-[10px] text-[var(--accent-emerald)]">
                      Б {g.whiteAccuracy}% · Ч {g.blackAccuracy}%
                    </div>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteGame(g.id)}
                  className="m-1.5 rounded p-1 text-[var(--text-muted)] opacity-0 transition hover:bg-red-500/15 hover:text-red-400 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
                  aria-label={`Удалить партию ${g.title}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      {/* CENTER: Board + EvalBar + Visual Layer Controls */}
      <section className="order-1 flex min-w-0 flex-col items-center justify-start lg:order-2">
        <div className="w-full min-w-0 max-w-[min(100%,636px)] space-y-2.5">
          <div className={prefs.overlays.showEvalBar ? 'pl-9' : ''}>
            {renderPlayerBar(topSide)}
          </div>

          <div className="flex items-stretch gap-2">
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

          <div className={prefs.overlays.showEvalBar ? 'pl-9' : ''}>
            {renderPlayerBar(bottomSide)}
          </div>

          {/* Transport & Board Actions */}
          <div className={`flex flex-wrap items-center justify-between gap-2 ${prefs.overlays.showEvalBar ? 'sm:pl-9' : ''}`}>
            <div className="flex flex-wrap items-center gap-1">
              <button type="button" onClick={goStart} className="cf-btn px-2 py-1.5" title="В начало (Home)" aria-label="В начало партии">
                <ChevronFirst className="h-4 w-4" />
              </button>
              <button type="button" onClick={goPrev} className="cf-btn px-2.5 py-1.5" title="Назад (←)" aria-label="Предыдущий ход">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button type="button" onClick={goNext} className="cf-btn px-2.5 py-1.5" title="Вперёд (→)" aria-label="Следующий ход">
                <ChevronRight className="h-4 w-4" />
              </button>
              <button type="button" onClick={goEnd} className="cf-btn px-2 py-1.5" title="В конец (End)" aria-label="В конец партии">
                <ChevronLast className="h-4 w-4" />
              </button>
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
                className="cf-btn whitespace-nowrap px-2.5 py-1.5 text-xs"
                title="Перевернуть доску (F)"
              >
                <FlipVertical2 className="h-3.5 w-3.5" />
                Поворот
              </button>
              <button type="button" onClick={handleCopyFen} className="cf-btn whitespace-nowrap px-2.5 py-1.5 text-xs">
                <Copy className="h-3.5 w-3.5" />
                FEN
              </button>
              <button type="button" onClick={handleDownloadPgn} className="cf-btn whitespace-nowrap px-2.5 py-1.5 text-xs">
                <Download className="h-3.5 w-3.5" />
                PGN
              </button>
            </div>
          </div>

          {/* Visual Layers Toggle Strip — single crisp balanced row on desktop, clean wrap on mobile */}
          <div className={`${prefs.overlays.showEvalBar ? 'sm:ml-9' : ''} flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2`}>
            <span className="mr-0.5 flex items-center gap-1 text-[11px] font-semibold text-[var(--text-muted)]" title="Переключаемые слои на доске">
              <Eye className="h-3.5 w-3.5" />
            </span>
            <button
              type="button"
              aria-pressed={prefs.overlays.showBestArrow}
              onClick={() => onUpdateOverlays({ showBestArrow: !prefs.overlays.showBestArrow })}
              className={`cf-btn px-2 py-1 text-[11px] ${prefs.overlays.showBestArrow ? 'cf-chip-active' : ''}`}
            >
              <Sparkles className="h-3 w-3" /> Лучший
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.showThreatArrow}
              onClick={() => onUpdateOverlays({ showThreatArrow: !prefs.overlays.showThreatArrow })}
              className={`cf-btn px-2 py-1 text-[11px] ${prefs.overlays.showThreatArrow ? 'cf-chip-active' : ''}`}
            >
              <Flame className="h-3 w-3" /> Угроза
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.showHangingPieces}
              onClick={() => onUpdateOverlays({ showHangingPieces: !prefs.overlays.showHangingPieces })}
              className={`cf-btn px-2 py-1 text-[11px] ${prefs.overlays.showHangingPieces ? 'cf-chip-active' : ''}`}
            >
              <ShieldAlert className="h-3 w-3" /> Висящие
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.showControlHeatmap}
              onClick={() => onUpdateOverlays({ showControlHeatmap: !prefs.overlays.showControlHeatmap })}
              className={`cf-btn px-2 py-1 text-[11px] ${prefs.overlays.showControlHeatmap ? 'cf-chip-active' : ''}`}
            >
              <Grid2x2 className="h-3 w-3" /> Контроль
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.showEvalBar}
              onClick={() => onUpdateOverlays({ showEvalBar: !prefs.overlays.showEvalBar })}
              className={`cf-btn px-2 py-1 text-[11px] ${prefs.overlays.showEvalBar ? 'cf-chip-active' : ''}`}
            >
              Шкала
            </button>
            <button
              type="button"
              aria-pressed={prefs.overlays.soundEnabled}
              aria-label={prefs.overlays.soundEnabled ? 'Выключить звуки доски' : 'Включить звуки доски'}
              onClick={() => onUpdateOverlays({ soundEnabled: !prefs.overlays.soundEnabled })}
              className="cf-btn ml-auto px-2 py-1 text-[11px]"
              title="Звуки доски"
            >
              {prefs.overlays.soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            </button>
          </div>

          {copiedToast && (
            <div className="text-center text-xs font-medium text-[var(--accent-emerald)]">
              {copiedToast}
            </div>
          )}
        </div>
      </section>

      {/* RIGHT: Engine Lines, EvalChart, Offline Explainer & MoveTree */}
      <aside className="cf-card order-2 flex min-w-0 flex-col overflow-hidden lg:order-3 lg:max-h-[calc(100dvh-5.75rem)]">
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
              className={`cf-btn shrink-0 px-2.5 py-1.5 text-xs ${
                batchProgress ? 'border-red-500/50 text-red-400' : 'cf-btn-primary'
              }`}
            >
              {batchProgress ? (
                <>
                  <SquareIcon className="h-3 w-3 fill-current" />
                  Стоп ({batchProgress.completed}/{batchProgress.total})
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
                className="h-full bg-[var(--accent-primary)] transition-all duration-200"
                style={{ width: `${(batchProgress.completed / Math.max(1, batchProgress.total)) * 100}%` }}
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
                  <span className="font-semibold">Белые {activeGame.whiteAccuracy}%</span>
                  <span className="font-mono text-[var(--text-muted)]">
                    <span className="text-red-400">{summaryStats.wBlunders}??</span>{' '}
                    <span className="text-orange-400">{summaryStats.wMistakes}?</span>{' '}
                    <span className="text-yellow-400">{summaryStats.wInacc}?!</span>
                  </span>
                </div>
                <div className="cf-elevated flex items-center justify-between px-2.5 py-1.5">
                  <span className="font-semibold">Чёрные {activeGame.blackAccuracy}%</span>
                  <span className="font-mono text-[var(--text-muted)]">
                    <span className="text-red-400">{summaryStats.bBlunders}??</span>{' '}
                    <span className="text-orange-400">{summaryStats.bMistakes}?</span>{' '}
                    <span className="text-yellow-400">{summaryStats.bInacc}?!</span>
                  </span>
                </div>
              </div>
              {onExportBlundersToTactics &&
                summaryStats.wBlunders + summaryStats.bBlunders + summaryStats.wMistakes + summaryStats.bMistakes > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const added = onExportBlundersToTactics(activeGame);
                      flashToast(
                        added > 0
                          ? `В «Тактику» добавлено задач из ошибок: ${added}`
                          : 'Все ошибки этой партии уже в задачах'
                      );
                    }}
                    className="cf-btn w-full py-1.5 text-[11px]"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                    Конвертировать зевки в личные задачи (Тактика / Дятел)
                  </button>
                )}
            </div>
          )}
        </div>

        {/* Live Stockfish MultiPV Panel */}
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-primary)]/40 px-3 py-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              <Cpu className="h-3.5 w-3.5 text-[var(--accent-emerald)]" />
              Stockfish 19 WASM
              {liveEngineOn && topLive && (
                <span className="font-mono text-[10px] text-[var(--text-secondary)]">
                  d{topLive.depth}
                </span>
              )}
              {engineBusy && <Loader2 className="h-3 w-3 animate-spin text-[var(--accent-primary)]" />}
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={liveEngineOn}
                onChange={(e) => setLiveEngineOn(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              Живой расчёт
            </label>
          </div>

          {liveEngineOn ? (
            <div className="space-y-1">
              {engineLines.length === 0 ? (
                <div className="text-[11px] text-[var(--text-muted)]">Расчёт вариантов...</div>
              ) : (
                engineLines.map((line) => (
                  <div
                    key={line.multipv}
                    className="flex items-baseline gap-2 rounded-md bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  >
                    <span className="w-11 shrink-0 font-mono text-[11px] font-bold text-[var(--accent-primary)]">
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
              <div className="rounded-lg bg-[var(--bg-elevated)] p-2.5">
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
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[11px] text-red-300">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-400" />
                <span className="font-medium">Под боем:</span>
                {hangingNow.slice(0, 4).map((h) => (
                  <span key={h.square} className="rounded bg-black/25 px-1.5 py-0.5 font-mono">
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
            className="truncate text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
            title="ПКМ на доске рисует стрелки и круги"
          >
            Дерево ходов
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setLlmOpen((v) => !v)}
              className={`cf-btn cf-btn-ghost shrink-0 whitespace-nowrap px-2 py-1 text-[11px] ${llmOpen ? 'cf-chip-active' : ''}`}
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
              className="cf-btn cf-btn-ghost shrink-0 whitespace-nowrap px-2 py-1 text-[11px]"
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
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-2 text-xs outline-none focus:border-[var(--accent-primary)]"
            />
            <div className="mt-1.5 flex justify-end gap-1.5">
              <button type="button" onClick={() => setEditingNote(false)} className="cf-btn py-1 text-xs">
                Отмена
              </button>
              <button type="button" onClick={handleSaveNote} className="cf-btn cf-btn-primary py-1 text-xs">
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
    </div>
  );
};
