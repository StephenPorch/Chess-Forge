import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  Brain,
  ChevronDown,
  Clock,
  Cpu,
  Flag,
  FlipVertical2,
  Lightbulb,
  LineChart,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Swords,
  Undo2,
} from 'lucide-react';
import type {
  BoardArrow,
  Color,
  GameRecord,
  PieceSymbol,
  Square,
  UserPreferences,
} from '../types/chess';
import type { MimicryMoveDecision, OpponentProfile } from '../types/scouting';
import { computeMaterialBalance } from '../chess/boardAnalysis';
import { parseMultiPgn } from '../chess/pgnParser';
import { computeBotMove } from '../engine/mimicryEngine';
import { stockfish } from '../engine/stockfishClient';
import { loadLegendPresets } from '../storage/legendsLoader';
import { formatSan } from '../utils/notation';
import { playChessSound } from '../utils/sound';
import { useHangingCheck } from '../utils/useHangingCheck';
import { EvalBar } from '../components/EvalBar';
import { InteractiveBoard } from '../components/InteractiveBoard';

interface PlayPageProps {
  opponents: OpponentProfile[];
  prefs: UserPreferences;
  initialProfile?: OpponentProfile | null;
  initialFen?: string | null;
  initialUserColor?: Color | null;
  onSaveAndAnalyzeGame: (game: GameRecord) => void;
  onRecordSparringXp?: () => void;
  onGoScouting: () => void;
}

interface TimeControl {
  id: string;
  label: string;
  initialSec: number; // 0 = untimed
  incSec: number;
}

const TIME_CONTROLS: TimeControl[] = [
  { id: 'none', label: 'Без часов', initialSec: 0, incSec: 0 },
  { id: '3+2', label: '3+2', initialSec: 180, incSec: 2 },
  { id: '5+3', label: '5+3', initialSec: 300, incSec: 3 },
  { id: '10+0', label: '10+0', initialSec: 600, incSec: 0 },
  { id: '15+10', label: '15+10', initialSec: 900, incSec: 10 },
];

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const PIECE_UNICODE: Record<PieceSymbol, string> = {
  q: '♛',
  r: '♜',
  b: '♝',
  n: '♞',
  p: '♟',
  k: '♚',
};

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? '0' : ''}${rem}`;
}

interface PlayedEntry {
  ply: number;
  moveNumber: number;
  color: Color;
  san: string;
  uci: string;
  from: Square;
  to: Square;
  fen: string;
  decision?: MimicryMoveDecision;
}

export const PlayPage: React.FC<PlayPageProps> = ({
  opponents,
  prefs,
  initialProfile,
  initialFen,
  initialUserColor,
  onSaveAndAnalyzeGame,
  onRecordSparringXp,
  onGoScouting,
}) => {
  const [legends, setLegends] = useState<OpponentProfile[]>([]);
  const [mode, setMode] = useState<'mimic' | 'standard'>('mimic');
  const [selectedProfileId, setSelectedProfileId] = useState<string>(initialProfile?.id ?? 'legend_tal');
  const [sideChoice, setSideChoice] = useState<'w' | 'b' | 'random'>(initialUserColor ?? 'w');
  const [eloLevel, setEloLevel] = useState<number>(prefs.targetElo);
  const [useProfileElo, setUseProfileElo] = useState(false);
  const [bookStrictness, setBookStrictness] = useState(0.75);
  const [timeControlId, setTimeControlId] = useState<string>('none');
  const [coachEnabled, setCoachEnabled] = useState(true);

  // Live match state
  const [gameActive, setGameActive] = useState(false);
  const [startFen, setStartFen] = useState(initialFen ?? START_FEN);
  const [userColor, setUserColor] = useState<Color>(initialUserColor ?? 'w');
  const [orientation, setOrientation] = useState<Color>(initialUserColor ?? 'w');
  const [fen, setFen] = useState(initialFen ?? START_FEN);
  const [history, setHistory] = useState<PlayedEntry[]>([]);
  const [botThinking, setBotThinking] = useState(false);
  const [resultBanner, setResultBanner] = useState<{ result: string; reason: string } | null>(null);
  const [coachHintArrow, setCoachHintArrow] = useState<BoardArrow | null>(null);
  const [liveEval, setLiveEval] = useState<{ cp?: number; mate?: number }>({});
  const [activeTc, setActiveTc] = useState<TimeControl>(TIME_CONTROLS[0]);
  const [whiteSec, setWhiteSec] = useState(0);
  const [blackSec, setBlackSec] = useState(0);
  const [matchNonce, setMatchNonce] = useState(0);
  const hangingCheck = useHangingCheck(fen);

  const botAbortRef = useRef<AbortController | null>(null);
  const hintAbortRef = useRef<AbortController | null>(null);
  const sparringXpRecordedRef = useRef<boolean>(false);
  const detailsAsideRef = useRef<HTMLElement>(null);

  const awardSparringXpIfEligible = (pliesPlayed: number) => {
    if (sparringXpRecordedRef.current || pliesPlayed < 6) return;
    sparringXpRecordedRef.current = true;
    onRecordSparringXp?.();
  };

  useEffect(() => {
    let cancelled = false;
    loadLegendPresets().then((list) => {
      if (!cancelled) setLegends(list.map((x) => x.profile));
    });
    return () => {
      cancelled = true;
      botAbortRef.current?.abort();
      hintAbortRef.current?.abort();
    };
  }, []);

  const currentTurn = useMemo<Color>(() => (fen.split(' ')[1] === 'b' ? 'b' : 'w'), [fen]);

  const allProfiles = useMemo(() => {
    const savedById = new Map(opponents.map((o) => [o.id, o]));
    const legList = legends.map((l) => savedById.get(l.id) ?? l);
    const legIds = new Set(legList.map((l) => l.id));
    const custom = opponents.filter((o) => !legIds.has(o.id));
    return [...custom, ...legList];
  }, [opponents, legends]);

  const activeProfile = useMemo(() => {
    if (mode === 'standard') return null;
    return allProfiles.find((p) => p.id === selectedProfileId) ?? allProfiles[0] ?? null;
  }, [mode, allProfiles, selectedProfileId]);

  // If invoked from ScoutingPage with a specific profile/FEN, start immediately
  useEffect(() => {
    if (initialProfile) {
      setMode('mimic');
      setSelectedProfileId(initialProfile.id);
      const col: Color = initialUserColor ?? 'w';
      setSideChoice(col);
      startNewMatch(initialProfile, initialFen ?? START_FEN, col);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProfile?.id, initialFen, initialUserColor]);

  const tc = useMemo(
    () => TIME_CONTROLS.find((t) => t.id === timeControlId) ?? TIME_CONTROLS[0],
    [timeControlId]
  );

  const startNewMatch = (
    overrideProfile?: OpponentProfile | null,
    overrideFen?: string,
    overrideColor?: Color
  ) => {
    botAbortRef.current?.abort();
    botAbortRef.current = null;
    hintAbortRef.current?.abort();
    hintAbortRef.current = null;
    const chosenColor: Color =
      overrideColor ?? (sideChoice === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : sideChoice);
    const sFen = overrideFen ?? START_FEN;
    const matchTc = tc;
    setStartFen(sFen);
    setFen(sFen);
    setUserColor(chosenColor);
    setOrientation(chosenColor);
    setHistory([]);
    setBotThinking(false);
    setResultBanner(null);
    setCoachHintArrow(null);
    hangingCheck.reset();
    setLiveEval({});
    setActiveTc(matchTc);
    setWhiteSec(matchTc.initialSec);
    setBlackSec(matchTc.initialSec);
    setGameActive(true);
    sparringXpRecordedRef.current = false;
    setMatchNonce((n) => n + 1);
    if (overrideProfile) setSelectedProfileId(overrideProfile.id);
  };

  // Chess clock tick (uses snapshotted match time control, immune to sidebar picker changes)
  useEffect(() => {
    if (!gameActive || resultBanner || activeTc.initialSec === 0) return;
    const timer = setInterval(() => {
      if (currentTurn === 'w') {
        setWhiteSec((s) => Math.max(0, s - 1));
      } else {
        setBlackSec((s) => Math.max(0, s - 1));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [gameActive, resultBanner, activeTc.initialSec, currentTurn]);

  // Detect flag fall cleanly in an effect (strictly tied to active match time control)
  useEffect(() => {
    if (!gameActive || resultBanner || activeTc.initialSec === 0) return;
    if (whiteSec <= 0) {
      botAbortRef.current?.abort();
      setResultBanner({ result: '0-1', reason: 'У белых истекло время' });
      setGameActive(false);
    } else if (blackSec <= 0) {
      botAbortRef.current?.abort();
      setResultBanner({ result: '1-0', reason: 'У чёрных истекло время' });
      setGameActive(false);
    }
  }, [gameActive, resultBanner, activeTc.initialSec, whiteSec, blackSec]);

  // Check terminal game state helper
  const checkGameEnd = (nextFen: string) => {
    const c = new Chess(nextFen);
    if (!c.isGameOver()) return false;
    if (c.isCheckmate()) {
      const winner = c.turn() === 'w' ? '0-1' : '1-0';
      setResultBanner({
        result: winner,
        reason: winner === '1-0' ? 'Мат — победа белых' : 'Мат — победа чёрных',
      });
    } else if (c.isStalemate()) {
      setResultBanner({ result: '1/2-1/2', reason: 'Ничья (пат)' });
    } else if (c.isThreefoldRepetition()) {
      setResultBanner({ result: '1/2-1/2', reason: 'Ничья (троекратное повторение)' });
    } else if (c.isInsufficientMaterial()) {
      setResultBanner({ result: '1/2-1/2', reason: 'Ничья (недостаточно материала)' });
    } else {
      setResultBanner({ result: '1/2-1/2', reason: 'Ничья (правило 50 ходов)' });
    }
    setGameActive(false);
    awardSparringXpIfEligible(history.length + 1);
    return true;
  };

  // Trigger bot move whenever it's bot's turn
  useEffect(() => {
    if (!gameActive || resultBanner) return;
    const c = new Chess(fen);
    if (c.isGameOver()) {
      checkGameEnd(fen);
      return;
    }
    if (c.turn() === userColor) return;

    const controller = new AbortController();
    botAbortRef.current = controller;
    setBotThinking(true);

    const timer = setTimeout(async () => {
      try {
        const decision = await computeBotMove(fen, {
          profile: mode === 'mimic' ? activeProfile : null,
          standardElo: eloLevel,
          eloOverride: mode === 'mimic' && !useProfileElo ? eloLevel : undefined,
          bookStrictness,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        const next = new Chess(fen);
        const mv = next.move({
          from: decision.from,
          to: decision.to,
          promotion: decision.promotion,
        });
        if (!mv) return;

        const moveNumber = parseInt(fen.split(' ')[5] || '1', 10) || 1;
        const entry: PlayedEntry = {
          ply: history.length + 1,
          moveNumber,
          color: mv.color as Color,
          san: mv.san,
          uci: decision.uci,
          from: decision.from,
          to: decision.to,
          fen: next.fen(),
          decision,
        };

        if (activeTc.incSec > 0) {
          if (mv.color === 'w') setWhiteSec((s) => s + activeTc.incSec);
          else setBlackSec((s) => s + activeTc.incSec);
        }

        const snd = next.inCheck() ? 'check' : mv.captured ? 'capture' : mv.san.startsWith('O-O') ? 'castle' : 'move';
        playChessSound(snd, prefs.overlays.soundEnabled);
        setHistory((prev) => [...prev, { ...entry, ply: prev.length + 1 }]);
        setFen(next.fen());
        setCoachHintArrow(null);
        checkGameEnd(next.fen());
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') console.error(err);
      } finally {
        if (botAbortRef.current === controller) {
          botAbortRef.current = null;
          setBotThinking(false);
        }
      }
    }, 320);

    return () => {
      clearTimeout(timer);
      controller.abort();
      if (botAbortRef.current === controller) {
        botAbortRef.current = null;
        setBotThinking(false);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fen, gameActive, resultBanner, userColor, matchNonce]);

  // Lightweight live Eval Bar update in Coach mode when it's user's turn
  useEffect(() => {
    if (!coachEnabled || !gameActive || botThinking || resultBanner) return;
    const c = new Chess(fen);
    if (c.turn() !== userColor || c.isGameOver()) return;
    const ctrl = new AbortController();
    stockfish
      .analyzePosition(fen, { depth: 10, multiPv: 1, signal: ctrl.signal })
      .then((res) => {
        if (!ctrl.signal.aborted && res.lines[0]) {
          setLiveEval({ cp: res.lines[0].scoreCp, mate: res.lines[0].scoreMate });
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [fen, coachEnabled, gameActive, botThinking, resultBanner, userColor]);

  const handleUserMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (!gameActive || resultBanner || botThinking) return;
    hintAbortRef.current?.abort();
    const c = new Chess(fen);
    if (c.turn() !== userColor) return;
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!mv) return;

    const moveNumber = parseInt(fen.split(' ')[5] || '1', 10) || 1;
    const entry: PlayedEntry = {
      ply: history.length + 1,
      moveNumber,
      color: mv.color as Color,
      san: mv.san,
      uci: `${mv.from}${mv.to}${mv.promotion ?? ''}`,
      from: mv.from as Square,
      to: mv.to as Square,
      fen: c.fen(),
    };

    if (activeTc.incSec > 0) {
      if (mv.color === 'w') setWhiteSec((s) => s + activeTc.incSec);
      else setBlackSec((s) => s + activeTc.incSec);
    }

    const snd = c.inCheck() ? 'check' : mv.captured ? 'capture' : mv.san.startsWith('O-O') ? 'castle' : 'move';
    playChessSound(snd, prefs.overlays.soundEnabled);
    setHistory((prev) => [...prev, entry]);
    setFen(c.fen());
    setCoachHintArrow(null);
    checkGameEnd(c.fen());
  };

  const handleTakeback = () => {
    if (history.length === 0) return;
    botAbortRef.current?.abort();
    hintAbortRef.current?.abort();
    setBotThinking(false);
    setResultBanner(null);
    setGameActive(true);
    // Roll back to user's previous turn (typically 2 plies, or 1 if bot is thinking)
    let nextHist = history.slice(0, -1);
    if (nextHist.length > 0 && new Chess(nextHist[nextHist.length - 1].fen).turn() !== userColor) {
      nextHist = nextHist.slice(0, -1);
    }
    setHistory(nextHist);
    setFen(nextHist.length > 0 ? nextHist[nextHist.length - 1].fen : startFen);
    setCoachHintArrow(null);
  };

  const handleRequestHint = async () => {
    if (!gameActive || botThinking) return;
    hintAbortRef.current?.abort();
    const ctrl = new AbortController();
    hintAbortRef.current = ctrl;
    const targetFen = fen;
    try {
      const res = await stockfish.analyzePosition(targetFen, {
        depth: 12,
        multiPv: 1,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      const uci = res.bestMoveUci ?? res.lines[0]?.pvUci[0];
      if (uci && uci.length >= 4) {
        setCoachHintArrow({
          from: uci.slice(0, 2) as Square,
          to: uci.slice(2, 4) as Square,
          kind: 'best',
        });
      }
    } catch {
      // ignore aborted/failed hint requests
    }
  };

  const handleSaveToAnalyze = () => {
    const esc = (v: string) => v.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const oppName =
      mode === 'mimic' && activeProfile
        ? `${activeProfile.name} (Двойник ${useProfileElo ? activeProfile.estimatedElo : eloLevel})`
        : `Stockfish AI (${eloLevel} Elo)`;
    const white = userColor === 'w' ? 'Вы' : oppName;
    const black = userColor === 'b' ? 'Вы' : oppName;
    const res = resultBanner?.result ?? '*';
    const movesStr = history
      .map((h, idx) =>
        h.color === 'w'
          ? `${h.moveNumber}. ${h.san}`
          : idx === 0
            ? `${h.moveNumber}... ${h.san}`
            : h.san
      )
      .join(' ');
    const fenHeaders = startFen !== START_FEN ? `[SetUp "1"]\n[FEN "${esc(startFen)}"]\n` : '';
    const pgn = `[Event "Спарринг ChessForge"]\n[Date "${new Date().toISOString().slice(0, 10).replace(/-/g, '.')}"]\n[White "${esc(white)}"]\n[Black "${esc(black)}"]\n[Result "${esc(res)}"]\n${fenHeaders}\n${movesStr} ${res}\n`;
    const [parsed] = parseMultiPgn(pgn, 'pgn');
    if (parsed) onSaveAndAnalyzeGame(parsed);
  };

  const lastEntry = history[history.length - 1];
  const lastBotEntry = useMemo(() => {
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].decision) return history[i];
    }
    return undefined;
  }, [history]);
  const moveRows = useMemo(() => {
    const rows: Array<{ moveNumber: number; white?: PlayedEntry; black?: PlayedEntry }> = [];
    for (const entry of history) {
      if (entry.color === 'w') {
        rows.push({ moveNumber: entry.moveNumber, white: entry });
      } else {
        const lastRow = rows[rows.length - 1];
        if (lastRow && lastRow.moveNumber === entry.moveNumber && !lastRow.black) {
          lastRow.black = entry;
        } else {
          rows.push({ moveNumber: entry.moveNumber, black: entry });
        }
      }
    }
    return rows;
  }, [history]);
  const material = useMemo(() => computeMaterialBalance(fen), [fen]);

  const arrows = useMemo<BoardArrow[]>(() => {
    const list: BoardArrow[] = [];
    if (coachHintArrow) list.push(coachHintArrow);
    if (coachEnabled && lastEntry?.decision && lastEntry.color !== userColor) {
      list.push({ from: lastEntry.from, to: lastEntry.to, kind: 'opponent' });
    }
    return list;
  }, [coachHintArrow, coachEnabled, lastEntry, userColor]);

  const opponentLabel =
    mode === 'mimic' && activeProfile
      ? `${activeProfile.name}`
      : `Stockfish ИИ (~${eloLevel} Elo)`;

  const topSide: Color = orientation === 'w' ? 'b' : 'w';
  const bottomSide: Color = orientation;

  const renderPlayerStrip = (side: Color) => {
    const isUser = side === userColor;
    const name = isUser ? 'Вы' : opponentLabel;
    const sub = isUser
      ? `${prefs.targetElo} Elo`
      : mode === 'mimic' && activeProfile
        ? `${activeProfile.styleArchetype} · ~${useProfileElo ? activeProfile.estimatedElo : eloLevel}`
        : `Калибровка ${eloLevel} Elo`;
    const captured = side === 'w' ? material.capturedByWhite : material.capturedByBlack;
    const adv = side === 'w' ? material.diff : -material.diff;
    const sec = side === 'w' ? whiteSec : blackSec;
    const turnNow = currentTurn === side && gameActive && !resultBanner;

    return (
      <div className="flex items-center justify-between gap-2 px-1 py-1 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-3 w-3 shrink-0 rounded-sm border ${
              side === 'w' ? 'border-slate-500 bg-[#f4f1ea]' : 'border-slate-500 bg-[#1c2028]'
            }`}
          />
          <span className="truncate font-semibold">{name}</span>
          <span className="hidden truncate text-[11px] text-[var(--text-muted)] sm:inline">{sub}</span>
          <div className="hidden items-center gap-0.5 text-[13px] text-[var(--text-muted)] md:flex">
            {captured.slice(0, 8).map((p, i) => (
              <span key={`${p}-${i}`} className="-mr-0.5">{PIECE_UNICODE[p]}</span>
            ))}
            {adv > 0 && <span className="ml-1 font-mono text-[11px] font-bold text-[var(--accent-emerald)]">+{adv}</span>}
          </div>
        </div>
        {activeTc.initialSec > 0 && (
          <span
            className={`cf-num flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1 font-mono text-xs font-bold ${
              turnNow
                ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]'
                : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
            }`}
          >
            <Clock className="h-3 w-3" />
            {formatClock(sec)}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto grid min-h-0 w-full max-w-[1520px] flex-1 grid-cols-1 items-start gap-4 px-2.5 py-2.5 sm:gap-5 sm:p-4 lg:grid-cols-[296px_minmax(0,1fr)_356px] lg:p-5">
      {/* LEFT: Match Setup & Opponent Style Card (below board on mobile) */}
      <aside className="cf-card order-3 flex min-w-0 flex-col gap-3.5 p-4 lg:order-1 lg:max-h-[calc(100dvh-6rem)] lg:overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Настройка спарринга</h2>
          <button type="button" onClick={onGoScouting} className="cf-btn cf-btn-ghost px-2 py-1 text-[11px]">
            Все досье
          </button>
        </div>

        {/* Mode Switch */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[var(--bg-elevated)] p-1">
          <button
            type="button"
            onClick={() => setMode('mimic')}
            className={`rounded-lg py-1.5 text-xs font-semibold transition ${
              mode === 'mimic'
                ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                : 'text-[var(--text-muted)]'
            }`}
          >
            Двойник стиля
          </button>
          <button
            type="button"
            onClick={() => setMode('standard')}
            className={`rounded-lg py-1.5 text-xs font-semibold transition ${
              mode === 'standard'
                ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                : 'text-[var(--text-muted)]'
            }`}
          >
            Обычный ИИ
          </button>
        </div>

        {mode === 'mimic' && (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                Профиль соперника
              </label>
              <select
                value={selectedProfileId}
                onChange={(e) => setSelectedProfileId(e.target.value)}
                className="w-full truncate rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-2 text-xs font-medium"
              >
                {allProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.isLegend ? '★ ' : ''}
                    {p.name} (~{p.estimatedElo})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-[var(--text-secondary)]">Следование дебютной книге</span>
                <span className="font-mono font-semibold text-[var(--accent-primary)]">
                  {Math.round(bookStrictness * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={bookStrictness}
                onChange={(e) => setBookStrictness(Number(e.target.value))}
                className="w-full accent-[var(--accent-primary)]"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={useProfileElo}
                onChange={(e) => setUseProfileElo(e.target.checked)}
                className="accent-[var(--accent-primary)]"
              />
              Играть в полную силу профиля (~{activeProfile?.estimatedElo ?? 1800} Elo)
            </label>
          </div>
        )}

        {(mode === 'standard' || !useProfileElo) && (
          <div>
            <div className="mb-1 flex justify-between text-xs">
              <span className="text-[var(--text-secondary)]">
                {mode === 'mimic' ? 'Сила двойника (калибровка)' : 'Сила Stockfish'}
              </span>
              <span className="font-mono font-bold text-[var(--accent-primary)]">{eloLevel} Elo</span>
            </div>
            <input
              type="range"
              min={800}
              max={2200}
              step={50}
              value={eloLevel}
              onChange={(e) => setEloLevel(Number(e.target.value))}
              className="w-full accent-[var(--accent-primary)]"
            />
          </div>
        )}

        {/* Color & Clock */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="mb-1 text-xs font-medium text-[var(--text-secondary)]">Ваш цвет</div>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'w', label: 'Б' },
                  { id: 'random', label: '?' },
                  { id: 'b', label: 'Ч' },
                ] as const
              ).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSideChoice(c.id)}
                  className={`cf-btn px-0 py-1.5 text-xs ${sideChoice === c.id ? 'cf-chip-active' : ''}`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              Контроль
            </label>
            <select
              value={timeControlId}
              onChange={(e) => setTimeControlId(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2 py-1.5 text-xs"
            >
              {TIME_CONTROLS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <label className="cf-elevated flex cursor-pointer items-center justify-between px-3 py-2.5 text-xs">
          <span className="flex items-center gap-2 font-medium">
            <Brain className="h-4 w-4 text-[var(--accent-primary)]" />
            Режим «Коуч у плеча»
          </span>
          <input
            type="checkbox"
            checked={coachEnabled}
            onChange={(e) => setCoachEnabled(e.target.checked)}
            className="accent-[var(--accent-primary)]"
          />
        </label>

        <button
          type="button"
          onClick={() => startNewMatch()}
          className="cf-btn cf-btn-primary w-full py-2.5 text-xs"
        >
          <Play className="h-4 w-4 fill-current" />
          {gameActive ? 'Перезапустить партию' : 'Начать спарринг'}
        </button>

        {/* Active Opponent Mini-Brief */}
        {mode === 'mimic' && activeProfile && (
          <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--accent-primary)]" /> Памятка на соперника
            </div>
            <div className="grid grid-cols-3 gap-1.5 text-center font-mono text-[11px]">
              <div className="cf-elevated py-1.5">
                <div className="text-[10px] text-[var(--text-muted)]">Агрес.</div>
                <div className="font-bold text-[var(--accent-primary)]">{activeProfile.styleDna.aggression}</div>
              </div>
              <div className="cf-elevated py-1.5">
                <div className="text-[10px] text-[var(--text-muted)]">Риск</div>
                <div className="font-bold text-[var(--accent-primary)]">{activeProfile.styleDna.tacticalRisk}</div>
              </div>
              <div className="cf-elevated py-1.5">
                <div className="text-[10px] text-[var(--text-muted)]">Размен</div>
                <div className="font-bold text-[var(--accent-primary)]">{activeProfile.styleDna.trades}</div>
              </div>
            </div>
            {activeProfile.gameplanTips[0] && (
              <p className="rounded-xl bg-[var(--bg-elevated)] p-2.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                {activeProfile.gameplanTips[0]}
              </p>
            )}
          </div>
        )}
      </aside>

      {/* CENTER: Live Board Workspace (first on mobile) */}
      <section className="cf-mobile-stage order-1 flex min-w-0 flex-col items-center justify-start lg:order-2">
        <div className="flex w-full min-w-0 max-w-[min(100%,636px)] flex-1 flex-col space-y-2.5">
          <div className={coachEnabled ? 'pl-6 lg:pl-9' : ''}>{renderPlayerStrip(topSide)}</div>

          <div className="flex items-stretch gap-1.5 lg:gap-2">
            {coachEnabled && (
              <EvalBar
                evalCp={liveEval.cp}
                evalMate={liveEval.mate}
                orientation={orientation}
              />
            )}
            <div className="relative min-w-0 flex-1">
              <InteractiveBoard
                fen={fen}
                orientation={orientation}
                interactive={gameActive && !resultBanner && !botThinking}
                keepAwake={gameActive && !resultBanner}
                lastMove={lastEntry ? { from: lastEntry.from, to: lastEntry.to } : undefined}
                arrows={arrows}
                overlays={{
                  ...prefs.overlays,
                  showControlHeatmap: false,
                  showHangingPieces: hangingCheck.active,
                }}
                onMove={handleUserMove}
              />

              {!gameActive && history.length === 0 && (
                <div className="absolute inset-0 z-30 flex items-center justify-center rounded-xl bg-black/50 p-3 backdrop-blur-[2px]">
                  <div className="cf-card flex max-w-xs flex-col items-center gap-3 p-5 text-center shadow-2xl">
                    <Swords className="h-8 w-8 text-[var(--accent-primary)]" />
                    <div className="text-sm font-bold">
                      {mode === 'mimic' && activeProfile ? `Спарринг: ${activeProfile.name}` : `Игра против Stockfish ${eloLevel}`}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)]">
                      Настройте параметры слева и нажмите «Начать спарринг» — бот сыграет по дебютному дереву и вектору стиля.
                    </p>
                    <button
                      type="button"
                      onClick={() => startNewMatch()}
                      className="cf-btn cf-btn-primary w-full py-2 text-xs"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" /> Начать партию
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className={coachEnabled ? 'pl-6 lg:pl-9' : ''}>{renderPlayerStrip(bottomSide)}</div>

          {/* Match Action Controls — symmetric full-width grid on mobile, balanced single row on desktop */}
          <div className={`${coachEnabled ? 'lg:pl-9' : ''} space-y-1.5 lg:flex lg:flex-wrap lg:items-center lg:gap-1.5 lg:space-y-0`}>
            <div className={`grid gap-1.5 lg:contents ${coachEnabled ? 'grid-cols-3' : 'grid-cols-2'}`}>
              <button
                type="button"
                onClick={handleTakeback}
                disabled={history.length === 0}
                className="cf-btn whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5"
              >
                <Undo2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Назад</span>
              </button>
              {coachEnabled && (
                <button
                  type="button"
                  onClick={handleRequestHint}
                  disabled={!gameActive || botThinking || Boolean(resultBanner)}
                  className="cf-btn whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5"
                >
                  <Lightbulb className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Подсказка</span>
                </button>
              )}
              <button
                type="button"
                aria-pressed={hangingCheck.active}
                onClick={hangingCheck.toggle}
                disabled={!gameActive || botThinking || Boolean(resultBanner)}
                title="Проверить фигуры под угрозой (подсказка на текущий ход)"
                className={`cf-btn whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5 ${hangingCheck.active ? 'cf-chip-active' : ''}`}
              >
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{hangingCheck.buttonLabel}</span>
              </button>
            </div>

            <div
              className={`grid gap-1.5 lg:ml-auto lg:flex lg:items-center ${
                gameActive && !resultBanner && history.length > 0
                  ? 'grid-cols-3'
                  : (gameActive && !resultBanner) || history.length > 0
                    ? 'grid-cols-2'
                    : 'grid-cols-1'
              }`}
            >
              <button
                type="button"
                onClick={() => setOrientation((o) => (o === 'w' ? 'b' : 'w'))}
                className="cf-btn whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5"
              >
                <FlipVertical2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Поворот</span>
              </button>
              {gameActive && !resultBanner && (
                <button
                  type="button"
                  onClick={() => {
                    botAbortRef.current?.abort();
                    setResultBanner({
                      result: userColor === 'w' ? '0-1' : '1-0',
                      reason: 'Партия завершена (сдача)',
                    });
                    setGameActive(false);
                    awardSparringXpIfEligible(history.length);
                  }}
                  className="cf-btn whitespace-nowrap px-2 py-1.5 text-xs text-[var(--text-secondary)] lg:px-2.5"
                >
                  <Flag className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Сдаться</span>
                </button>
              )}
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={handleSaveToAnalyze}
                  className="cf-btn cf-btn-primary whitespace-nowrap px-2 py-1.5 text-xs lg:px-2.5"
                >
                  <LineChart className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">В Анализ</span>
                </button>
              )}
            </div>
          </div>

          {/* Mobile compact status / result bar (keeps match outcome & rematch on first screen) */}
          <div className="lg:hidden">
            {resultBanner ? (
              <div className="space-y-2 rounded-2xl border border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[var(--accent-primary)]">
                    {resultBanner.reason}
                  </span>
                  <span className="cf-num shrink-0 font-mono text-sm font-black">
                    {resultBanner.result}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => startNewMatch()}
                    className="cf-btn cf-btn-primary text-xs"
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Реванш
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveToAnalyze}
                    className="cf-btn text-xs"
                  >
                    <LineChart className="h-3.5 w-3.5" /> Разобрать
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs">
                <span className="min-w-0 truncate text-[var(--text-secondary)]">
                  {botThinking
                    ? 'Двойник обдумывает ход...'
                    : lastBotEntry?.decision && coachEnabled
                      ? `${lastBotEntry.decision.reasonTitle}: ${lastBotEntry.decision.coachTip}`
                      : gameActive
                        ? 'Ваш ход'
                        : 'Готов к спаррингу'}
                </span>
                {botThinking ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent-primary)]" />
                ) : (
                  <Cpu className="h-4 w-4 shrink-0 text-[var(--accent-emerald)]" />
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              detailsAsideRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
            className="mt-auto flex w-full items-center justify-center gap-1 pt-1 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)] lg:hidden"
          >
            <span>Коуч, запись ходов и настройки</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </section>

      {/* RIGHT: Coach-at-Shoulder Feed & Move List */}
      <aside
        ref={detailsAsideRef}
        className="cf-card order-2 flex min-w-0 scroll-mt-14 flex-col overflow-hidden lg:order-3 lg:h-[676px]"
      >
        {/* Status / Result Banner */}
        <div className="border-b border-[var(--border-subtle)] p-3.5">
          {resultBanner ? (
            <div className="space-y-2.5 rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--accent-primary)]">
                  {resultBanner.reason}
                </span>
                <span className="shrink-0 font-mono text-sm font-black">{resultBanner.result}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={handleSaveToAnalyze} className="cf-btn cf-btn-primary flex-1 py-1.5 text-xs">
                  <LineChart className="h-3.5 w-3.5" /> Разобрать партию
                </button>
                <button type="button" onClick={() => startNewMatch()} className="cf-btn py-1.5 text-xs">
                  <RotateCcw className="h-3.5 w-3.5" /> Реванш
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[var(--text-secondary)]">
                {botThinking ? 'Двойник обдумывает ход...' : gameActive ? 'Ваш ход' : 'Готов к спаррингу'}
              </span>
              {botThinking ? (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
              ) : (
                <Cpu className="h-4 w-4 text-[var(--accent-emerald)]" />
              )}
            </div>
          )}
        </div>

        {/* Coach-at-Shoulder Explanation Panel */}
        {coachEnabled && (
          <div className="space-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-primary)] p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--accent-primary)]">
              <Brain className="h-3.5 w-3.5" /> Коуч у плеча
            </div>
            {lastBotEntry?.decision ? (
              <div className="space-y-2">
                <div className="cf-elevated space-y-1 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--accent-primary)]">
                      {lastBotEntry.decision.reasonTitle}
                    </span>
                    <span className="font-chess rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-xs font-bold">
                      {formatSan(lastBotEntry.san, prefs.notation, lastBotEntry.color)}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--text-primary)]">
                    {lastBotEntry.decision.reasonDetail}
                  </p>
                </div>
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.08] p-2.5 text-[11px] leading-relaxed text-emerald-200">
                  <strong className="font-semibold text-emerald-400">Совет: </strong>
                  {lastBotEntry.decision.coachTip}
                </div>
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                Здесь в реальном времени отображаются мотивы ходов двойника (дебютная книга, ось Style DNA, фазовые неточности) и тактические советы.
              </p>
            )}
          </div>
        )}

        {/* Move List */}
        <div className="border-b border-[var(--border-subtle)] px-3.5 py-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Запись партии ({history.length} полуходов)
        </div>
        <div className="cf-scroll max-h-[280px] flex-1 p-3 lg:max-h-none">
          {history.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              Ходы партии появятся здесь
            </div>
          ) : (
            <div className="font-chess space-y-1 text-xs">
              {moveRows.map((row, rowIdx) => (
                <div
                  key={`${row.moveNumber}-${rowIdx}`}
                  className="grid grid-cols-[34px_1fr_1fr] items-center rounded-lg px-2 py-1 odd:bg-[var(--bg-elevated)]"
                >
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {row.moveNumber}.
                  </span>
                  <span className="font-medium">
                    {row.white ? formatSan(row.white.san, prefs.notation, row.white.color) : '…'}
                  </span>
                  <span className="font-medium">
                    {row.black ? formatSan(row.black.san, prefs.notation, row.black.color) : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
