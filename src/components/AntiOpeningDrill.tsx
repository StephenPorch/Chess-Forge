import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cpu,
  FastForward,
  Lightbulb,
  Loader2,
  RotateCcw,
  ShieldAlert,
  Swords,
  Target,
  Undo2,
} from 'lucide-react';
import type { BoardArrow, Color, EngineLine, NotationMode, OverlaySettings, PieceSymbol, Square } from '../types/chess';
import type { OpeningLineSummary, OpponentProfile } from '../types/scouting';
import {
  DEFAULT_MAX_SOUND_CP_LOSS,
  START_FEN,
  evaluateUserAntiMove,
  getOpponentBookResponses,
  getOpponentPreparedBranches,
  pickOpponentOpeningMove,
  rankAntiOpeningCandidates,
  trimOpeningLineToEco,
  type AntiBookStatus,
  type AntiOpeningCandidate,
} from '../engine/antiOpening';
import { computeBotMove } from '../engine/mimicryEngine';
import { stockfish } from '../engine/stockfishClient';
import { formatEval, formatSan } from '../utils/notation';
import { playChessSound } from '../utils/sound';
import { useHangingCheck } from '../utils/useHangingCheck';
import { InteractiveBoard } from './InteractiveBoard';

interface AntiOpeningDrillProps {
  profile: OpponentProfile;
  line: OpeningLineSummary;
  notation: NotationMode;
  overlays: OverlaySettings;
  ecoReady?: boolean;
  onStartSparringFromPosition: (fen: string, userColor: Color) => void;
}

interface DrillStep {
  fenBefore: string;
  fenAfter: string;
  uci: string;
  san: string;
  from: Square;
  to: Square;
  color: Color;
  ply: number;
  tag: 'eco' | 'book' | 'twin' | 'anti_out' | 'anti_weak' | 'solid';
  oppWinRate?: number | null;
  oppGamesCount?: number;
}

interface FeedbackBanner {
  kind: 'info' | 'ok' | 'anti' | 'warn' | 'blunder';
  text: string;
}

function bookStatusBadge(
  status: AntiBookStatus,
  oppGamesCount: number,
  oppWinRate: number | null
): { label: string; className: string } {
  if (status === 'out_of_book') {
    return {
      label: 'Вне книги',
      className: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/35',
    };
  }
  if (status === 'weak_branch') {
    return {
      label: `Уязвимость (${oppWinRate ?? 0}% · ${oppGamesCount} п.)`,
      className: 'bg-amber-500/20 text-amber-300 border-amber-500/35',
    };
  }
  if (status === 'rare_branch') {
    return {
      label: `Редко (${oppGamesCount} п.)`,
      className: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
    };
  }
  return {
    label: `Книга (${oppWinRate ?? 50}% · ${oppGamesCount} п.)`,
    className: 'bg-[var(--bg-elevated)] text-[var(--text-muted)] border-[var(--border-subtle)]',
  };
}

/**
 * Interactive Engine-Verified Anti-Opening Trainer:
 * - Opponent replies from their real opening book (following the selected ECO prefix
 *   while on-track, and switching to Mimicry Twin once taken out of book).
 * - User can play ANY sound counter-move (<= 0.6 pawn loss vs Stockfish 19 MultiPV).
 * - Sound moves that exit the opponent's book or steer into low-winrate branches
 *   are rewarded as anti-opening hits; blunders are rejected with exact SF refutation.
 */
export const AntiOpeningDrill: React.FC<AntiOpeningDrillProps> = ({
  profile,
  line,
  notation,
  overlays,
  ecoReady = true,
  onStartSparringFromPosition,
}) => {
  // User plays the OPPOSITE color of the profiled opponent
  const opponentColor: Color = line.playerColor;
  const userColor: Color = opponentColor === 'w' ? 'b' : 'w';

  const ecoGuide = useMemo(() => {
    void ecoReady;
    return trimOpeningLineToEco(line);
  }, [line, ecoReady]);

  const targetPlies = useMemo(
    () => Math.min(16, Math.max(10, ecoGuide.movesUci.length + 4)),
    [ecoGuide.movesUci.length]
  );

  const [history, setHistory] = useState<DrillStep[]>([]);
  const [resetNonce, setResetNonce] = useState(0);
  const [showHint, setShowHint] = useState(false);
  const [isAnalyzingPos, setIsAnalyzingPos] = useState(false);
  const [isCheckingMove, setIsCheckingMove] = useState(false);
  const [isOpponentThinking, setIsOpponentThinking] = useState(false);
  const [preEval, setPreEval] = useState<{ fen: string; lines: EngineLine[] } | null>(null);
  const [feedback, setFeedback] = useState<FeedbackBanner>({
    kind: 'info',
    text: `Вы играете ${userColor === 'w' ? 'белыми' : 'чёрными'} против ${line.ecoCode} (${profile.name}). Делайте любой крепкий ход (≤ ${(DEFAULT_MAX_SOUND_CP_LOSS / 100).toFixed(1)} п. по Stockfish), чтобы увести соперника из книги.`,
  });

  const preEvalAbortRef = useRef<AbortController | null>(null);
  const preEvalPromiseRef = useRef<{ fen: string; promise: Promise<EngineLine[]> } | null>(null);
  const moveCheckAbortRef = useRef<AbortController | null>(null);
  const oppAbortRef = useRef<AbortController | null>(null);

  const fen = history.length > 0 ? history[history.length - 1].fenAfter : START_FEN;
  const hangingCheck = useHangingCheck(fen);
  const plyIdx = history.length;
  const lastMove = useMemo(() => {
    if (history.length === 0) return undefined;
    const last = history[history.length - 1];
    return { from: last.from, to: last.to };
  }, [history]);

  const { turn, isGameOver } = useMemo(() => {
    const c = new Chess(fen);
    return { turn: c.turn() as Color, isGameOver: c.isGameOver() };
  }, [fen]);

  const completed = isGameOver || plyIdx >= targetPlies;

  const onGuideTrack = useMemo(
    () =>
      history.every(
        (step, idx) => idx < ecoGuide.movesUci.length && step.uci === ecoGuide.movesUci[idx]
      ),
    [history, ecoGuide.movesUci]
  );

  const antiHitStep = useMemo(
    () => history.find((s) => s.color === userColor && (s.tag === 'anti_out' || s.tag === 'anti_weak')) ?? null,
    [history, userColor]
  );

  const cancelAllAsync = () => {
    preEvalAbortRef.current?.abort();
    preEvalAbortRef.current = null;
    preEvalPromiseRef.current = null;
    moveCheckAbortRef.current?.abort();
    moveCheckAbortRef.current = null;
    oppAbortRef.current?.abort();
    oppAbortRef.current = null;
    setIsAnalyzingPos(false);
    setIsCheckingMove(false);
    setIsOpponentThinking(false);
  };

  const resetDrill = () => {
    cancelAllAsync();
    setHistory([]);
    setShowHint(false);
    setPreEval(null);
    setResetNonce((n) => n + 1);
    setFeedback({
      kind: 'info',
      text: `Отработайте контригру против ${line.ecoCode} ${line.ruName ?? line.name}. Принимается любой ход с потерей ≤ ${(DEFAULT_MAX_SOUND_CP_LOSS / 100).toFixed(1)} п. по Stockfish 19.`,
    });
  };

  const jumpToEcoPosition = () => {
    if (ecoGuide.movesUci.length === 0) return;
    cancelAllAsync();
    const c = new Chess(START_FEN);
    const steps: DrillStep[] = [];
    for (let i = 0; i < ecoGuide.movesUci.length; i++) {
      const rawUci = ecoGuide.movesUci[i];
      if (!rawUci || rawUci.length < 4) break;
      const fenBefore = c.fen();
      const from = rawUci.slice(0, 2) as Square;
      const to = rawUci.slice(2, 4) as Square;
      const promotion = rawUci[4] as PieceSymbol | undefined;
      try {
        const mv = c.move({ from, to, promotion });
        if (!mv) break;
        steps.push({
          fenBefore,
          fenAfter: c.fen(),
          uci: `${mv.from}${mv.to}${mv.promotion ?? ''}`,
          san: mv.san,
          from: mv.from as Square,
          to: mv.to as Square,
          color: mv.color as Color,
          ply: i + 1,
          tag: 'eco',
        });
      } catch {
        break;
      }
    }
    setHistory(steps);
    setShowHint(false);
    setPreEval(null);
    setFeedback({
      kind: 'info',
      text: `Позиция ${line.ecoCode} (${steps.length} полуход.). Ищите сильнейшую контригру против книги ${profile.name}.`,
    });
  };

  const handleUndo = () => {
    let lastUserIdx = -1;
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].color === userColor) {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx === -1) return;
    cancelAllAsync();
    setHistory((prev) => prev.slice(0, lastUserIdx));
    setShowHint(false);
    setPreEval(null);
    setFeedback({
      kind: 'info',
      text: 'Ход возвращён — попробуйте другой анти-дебютный вариант.',
    });
  };

  useEffect(() => {
    resetDrill();
    return () => cancelAllAsync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line.id, profile.id]);

  // Background Stockfish MultiPV pre-analysis whenever it is the user's turn
  useEffect(() => {
    if (completed || turn !== userColor) return;
    if (preEval?.fen === fen) return;

    preEvalAbortRef.current?.abort();
    const controller = new AbortController();
    preEvalAbortRef.current = controller;
    setIsAnalyzingPos(true);

    const promise = stockfish
      .analyzePosition(fen, {
        depth: 11,
        multiPv: 5,
        signal: controller.signal,
      })
      .then((res) => res.lines)
      .catch(() => [] as EngineLine[]);

    preEvalPromiseRef.current = { fen, promise };

    promise.then((lines) => {
      if (controller.signal.aborted) return;
      setPreEval({ fen, lines });
      setIsAnalyzingPos(false);
    });

    return () => {
      controller.abort();
    };
  }, [completed, turn, userColor, fen, preEval?.fen, resetNonce]);

  // Auto-play opponent's move from their real book (or Mimicry Twin once out of book)
  useEffect(() => {
    if (completed || turn !== opponentColor) return;

    oppAbortRef.current?.abort();
    const controller = new AbortController();
    oppAbortRef.current = controller;

    const bookReply = pickOpponentOpeningMove({
      fen,
      ply: plyIdx,
      profile,
      opponentColor,
      guideUci: ecoGuide.movesUci,
      onGuideTrack,
    });

    if (bookReply) {
      const timer = setTimeout(() => {
        if (controller.signal.aborted) return;
        const c = new Chess(fen);
        let mv = null;
        try {
          mv = c.move({ from: bookReply.from, to: bookReply.to, promotion: bookReply.promotion });
        } catch {
          return;
        }
        if (!mv) return;
        const nextFen = c.fen();
        const nextPly = plyIdx + 1;
        const step: DrillStep = {
          fenBefore: fen,
          fenAfter: nextFen,
          uci: bookReply.uci,
          san: mv.san,
          from: mv.from as Square,
          to: mv.to as Square,
          color: opponentColor,
          ply: nextPly,
          tag: bookReply.source === 'book' ? 'book' : 'eco',
          oppWinRate: bookReply.winRate,
          oppGamesCount: bookReply.count,
        };
        setHistory((prev) => [...prev, step]);
        setShowHint(false);
        playChessSound(mv.captured ? 'capture' : 'move', overlays.soundEnabled);

        if (nextPly >= targetPlies) {
          setFeedback({
            kind: 'ok',
            text: 'Отлично! Ветка пройдена — можно закрепить позицию в живом спарринге с двойником.',
          });
        } else {
          const replySanFmt = formatSan(mv.san, notation, opponentColor);
          const statPart =
            bookReply.count && bookReply.totalCount
              ? ` (${bookReply.count}/${bookReply.totalCount} парт., ${bookReply.winRate ?? 50}%)`
              : '';
          setFeedback((prev) =>
            prev.kind === 'anti'
              ? {
                  kind: 'anti',
                  text: `${prev.text} Ответ ${profile.name}: ${replySanFmt}${statPart}.`,
                }
              : {
                  kind: 'info',
                  text: `${profile.name} сыграл ${replySanFmt}${statPart}. Ваш ход.`,
                }
          );
        }
      }, 320);

      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    }

    // Out of opponent's book -> opponent's mimicry twin improvises
    setIsOpponentThinking(true);
    const timer = setTimeout(async () => {
      try {
        const decision = await computeBotMove(fen, {
          profile,
          bookStrictness: 0.85,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const c = new Chess(fen);
        const mv = c.move({ from: decision.from, to: decision.to, promotion: decision.promotion });
        if (!mv) return;
        const nextFen = c.fen();
        const nextPly = plyIdx + 1;
        const step: DrillStep = {
          fenBefore: fen,
          fenAfter: nextFen,
          uci: decision.uci,
          san: mv.san,
          from: mv.from as Square,
          to: mv.to as Square,
          color: opponentColor,
          ply: nextPly,
          tag: 'twin',
        };
        setHistory((prev) => [...prev, step]);
        setShowHint(false);
        playChessSound(mv.captured ? 'capture' : 'move', overlays.soundEnabled);

        if (nextPly >= targetPlies) {
          setFeedback({
            kind: 'ok',
            text: 'Отлично! Соперник выбит из книги и ветка пройдена — можно закрепить позицию в спарринге.',
          });
        } else {
          const replySanFmt = formatSan(mv.san, notation, opponentColor);
          setFeedback((prev) =>
            prev.kind === 'anti'
              ? {
                  kind: 'anti',
                  text: `${prev.text} Двойник вне книги ответил ${replySanFmt}.`,
                }
              : {
                  kind: 'info',
                  text: `Вне книги двойник ${profile.name} ответил ${replySanFmt}. Ваш ход.`,
                }
          );
        }
      } catch {
        if (!controller.signal.aborted) {
          setFeedback({
            kind: 'warn',
            text: 'Движок не смог рассчитать ответ двойника. Нажмите «Сначала» или перейдите в спарринг.',
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsOpponentThinking(false);
        }
      }
    }, 220);

    return () => {
      clearTimeout(timer);
      controller.abort();
      setIsOpponentThinking(false);
    };
  }, [
    completed,
    turn,
    opponentColor,
    fen,
    plyIdx,
    profile,
    ecoGuide.movesUci,
    onGuideTrack,
    targetPlies,
    notation,
    overlays.soundEnabled,
    resetNonce,
  ]);

  const rankedCandidates = useMemo<AntiOpeningCandidate[]>(() => {
    if (completed || turn !== userColor || !preEval || preEval.fen !== fen) return [];
    return rankAntiOpeningCandidates({
      fen,
      userColor,
      profile,
      engineLines: preEval.lines,
    });
  }, [completed, turn, userColor, preEval, fen, profile]);

  const soundCandidates = useMemo(
    () => rankedCandidates.filter((c) => c.isSound).slice(0, 3),
    [rankedCandidates]
  );

  const oppBookStatsForCurrent = useMemo(() => {
    if (turn === opponentColor) {
      return getOpponentBookResponses(profile, opponentColor, fen);
    }
    return [];
  }, [turn, opponentColor, profile, fen]);

  const preparedUserBranches = useMemo(() => {
    if (turn === userColor && !isGameOver) {
      return getOpponentPreparedBranches(profile, opponentColor, fen);
    }
    return [];
  }, [turn, userColor, isGameOver, profile, opponentColor, fen]);

  const hintArrows = useMemo<BoardArrow[]>(() => {
    if (!showHint || completed || turn !== userColor || soundCandidates.length === 0) return [];
    const arr: BoardArrow[] = [
      {
        from: soundCandidates[0].from,
        to: soundCandidates[0].to,
        kind: 'best',
      },
    ];
    if (soundCandidates[1]) {
      arr.push({
        from: soundCandidates[1].from,
        to: soundCandidates[1].to,
        kind: 'plan',
      });
    }
    return arr;
  }, [showHint, completed, turn, userColor, soundCandidates]);

  const handleUserMove = async (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (completed || turn !== userColor || isCheckingMove || isOpponentThinking) return;

    const c = new Chess(fen);
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!mv) return;

    const playedUci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
    const playedSan = mv.san;
    const fenAfter = c.fen();
    const formattedSan = formatSan(playedSan, notation, userColor);

    moveCheckAbortRef.current?.abort();
    const checkController = new AbortController();
    moveCheckAbortRef.current = checkController;
    setIsCheckingMove(true);

    try {
      let precomputedLines: EngineLine[] = [];
      if (preEval?.fen === fen) {
        precomputedLines = preEval.lines;
      } else if (preEvalPromiseRef.current?.fen === fen) {
        precomputedLines = await preEvalPromiseRef.current.promise;
      } else {
        const res = await stockfish
          .analyzePosition(fen, { depth: 11, multiPv: 5, signal: checkController.signal })
          .catch(() => ({ fen, depth: 0, lines: [] as EngineLine[] }));
        precomputedLines = res.lines;
      }

      if (checkController.signal.aborted) return;

      // Only run a quick post-move check if the played move wasn't in Stockfish's top MultiPV lines
      let afterMoveEval: EngineLine | null = null;
      const inTopLines = precomputedLines.some((l) => l.pvUci[0] === playedUci);
      if (!inTopLines && precomputedLines.length > 0 && !c.isGameOver()) {
        const afterRes = await stockfish
          .analyzePosition(fenAfter, { depth: 10, multiPv: 1, signal: checkController.signal })
          .catch(() => ({ fen: fenAfter, depth: 0, lines: [] as EngineLine[] }));
        afterMoveEval = afterRes.lines[0] ?? null;
      } else if (!inTopLines && c.isGameOver()) {
        const afterRes = await stockfish
          .analyzePosition(fenAfter, { depth: 1, multiPv: 1, signal: checkController.signal })
          .catch(() => ({ fen: fenAfter, depth: 0, lines: [] as EngineLine[] }));
        afterMoveEval = afterRes.lines[0] ?? null;
      }

      if (checkController.signal.aborted) return;

      const verdict = evaluateUserAntiMove({
        fenBefore: fen,
        fenAfter,
        moveUci: playedUci,
        userColor,
        profile,
        precomputedLines,
        afterMoveEval,
      });

      if (verdict.accepted) {
        const nextPly = plyIdx + 1;
        const stepTag: DrillStep['tag'] =
          verdict.bookStatus === 'out_of_book'
            ? 'anti_out'
            : verdict.bookStatus === 'weak_branch'
              ? 'anti_weak'
              : 'solid';

        const step: DrillStep = {
          fenBefore: fen,
          fenAfter,
          uci: playedUci,
          san: playedSan,
          from: mv.from as Square,
          to: mv.to as Square,
          color: userColor,
          ply: nextPly,
          tag: stepTag,
          oppWinRate: verdict.oppWinRate,
          oppGamesCount: verdict.oppGamesCount,
        };

        setHistory((prev) => [...prev, step]);
        setShowHint(false);
        playChessSound(
          nextPly >= targetPlies || verdict.severity === 'anti_hit'
            ? 'success'
            : mv.captured
              ? 'capture'
              : 'move',
          overlays.soundEnabled
        );

        const evalStr =
          verdict.evalAfterWhiteCp !== undefined || verdict.evalAfterWhiteMate !== undefined
            ? `, оценка ${formatEval(verdict.evalAfterWhiteCp, verdict.evalAfterWhiteMate)}`
            : '';

        if (nextPly >= targetPlies || c.isGameOver()) {
          setFeedback({
            kind: 'ok',
            text: `Отлично! Ветка пройдена (${formattedSan}${evalStr}) — закрепите позицию в живом спарринге с двойником.`,
          });
        } else if (verdict.severity === 'anti_hit' && verdict.bookStatus === 'out_of_book') {
          setFeedback({
            kind: 'anti',
            text: `Анти-дебют (${formattedSan}${evalStr}): ${profile.name} не встречал эту позицию в базе — соперник выбит из книги!`,
          });
        } else if (verdict.severity === 'anti_hit' && verdict.bookStatus === 'weak_branch') {
          setFeedback({
            kind: 'anti',
            text: `Точный увод (${formattedSan}${evalStr}): в этой ветке у ${profile.name} всего ${verdict.oppWinRate ?? 0}% побед (${verdict.oppGamesCount} парт.).`,
          });
        } else if (verdict.severity === 'no_engine') {
          setFeedback({
            kind: 'ok',
            text: `Ход ${formattedSan} принят. Ждём ответ ${profile.name}...`,
          });
        } else {
          const lossStr = verdict.cpLoss <= 10 ? 'точность 100%' : `потеря ${(verdict.cpLoss / 100).toFixed(1)} п.`;
          setFeedback({
            kind: 'ok',
            text: `Крепкий ход (${formattedSan}, ${lossStr}${evalStr}). Ждём ответ ${profile.name}...`,
          });
        }
      } else {
        playChessSound('blunder', overlays.soundEnabled);
        const lossPawns = (verdict.cpLoss / 100).toFixed(1);
        const refutationPart = verdict.refutationSan
          ? ` (опровержение: ${formatSan(verdict.refutationSan, notation, opponentColor)})`
          : '';
        if (verdict.severity === 'blunder') {
          setFeedback({
            kind: 'blunder',
            text: `Зевок! ${formattedSan} теряет ${lossPawns} п.${refutationPart}. Попробуйте другой ход или нажмите «Подсказка».`,
          });
        } else {
          setFeedback({
            kind: 'warn',
            text: `Неточность: ${formattedSan} теряет ${lossPawns} п.${refutationPart} (допуск ≤ ${(DEFAULT_MAX_SOUND_CP_LOSS / 100).toFixed(1)} п.). Попробуйте точнее или нажмите «Подсказка».`,
          });
        }
      }
    } finally {
      if (!checkController.signal.aborted) {
        setIsCheckingMove(false);
      }
    }
  };

  const canUndo = history.some((s) => s.color === userColor);
  const canJumpToEco = ecoGuide.movesUci.length >= 2 && plyIdx < ecoGuide.movesUci.length;

  return (
    <div className="cf-card grid grid-cols-1 gap-5 p-4 lg:grid-cols-[minmax(0,440px)_1fr] lg:p-5">
      <div className="mx-auto w-full max-w-[440px]">
        <InteractiveBoard
          fen={fen}
          orientation={userColor}
          interactive={!completed && turn === userColor && !isCheckingMove && !isOpponentThinking}
          keepAwake={!completed}
          lastMove={lastMove}
          arrows={hintArrows}
          overlays={{
            ...overlays,
            showControlHeatmap: false,
            showHangingPieces: hangingCheck.active,
          }}
          onMove={handleUserMove}
        />
      </div>

      <div className="flex min-w-0 flex-col justify-between gap-4">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--accent-primary)]">
              {line.ecoCode}
            </span>
            <h3 className="text-sm font-semibold">{line.ruName ?? line.name}</h3>
            <span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
              Вы за {userColor === 'w' ? 'белых' : 'чёрных'}
            </span>
            {antiHitStep && (
              <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                <Target className="h-3 w-3" />
                {antiHitStep.tag === 'anti_out'
                  ? 'Выбит из книги!'
                  : `Увод в слабость (${antiHitStep.oppWinRate ?? 0}%)`}
              </span>
            )}
          </div>

          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{line.antiPlan}</p>

          {/* Progress */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                Глубина анти-дебюта
                {(isAnalyzingPos || isCheckingMove || isOpponentThinking) && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-[var(--accent-primary)]">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {isCheckingMove
                      ? 'Проверка SF 19...'
                      : isOpponentThinking
                        ? 'Двойник думает...'
                        : 'SF 19...'}
                  </span>
                )}
              </span>
              <span className="font-mono font-semibold text-[var(--text-primary)]">
                {Math.min(plyIdx, targetPlies)} / {targetPlies} полуходов
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className="h-full bg-[var(--accent-emerald)] transition-all duration-300"
                style={{ width: `${(Math.min(plyIdx, targetPlies) / Math.max(1, targetPlies)) * 100}%` }}
              />
            </div>
          </div>

          {/* Feedback banner */}
          <div
            className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs leading-relaxed ${
              feedback.kind === 'anti' || feedback.kind === 'ok'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : feedback.kind === 'blunder'
                  ? 'border-red-500/40 bg-red-500/10 text-red-300'
                  : feedback.kind === 'warn'
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
            }`}
          >
            {feedback.kind === 'anti' ? (
              <Target className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            ) : feedback.kind === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            ) : feedback.kind === 'blunder' || feedback.kind === 'warn' ? (
              <AlertTriangle
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  feedback.kind === 'blunder' ? 'text-red-400' : 'text-amber-400'
                }`}
              />
            ) : (
              <Cpu className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
            )}
            <span>{feedback.text}</span>
          </div>

          {/* Stockfish + Opponent Book Hint Recommendations */}
          {showHint && !completed && turn === userColor && (
            <div className="space-y-2 rounded-xl border border-[var(--accent-primary)] bg-[var(--bg-primary)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
                  <Lightbulb className="h-3.5 w-3.5" /> Рекомендации Stockfish против книги {profile.name}
                </span>
                {isAnalyzingPos && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-muted)]" />}
              </div>
              {soundCandidates.length === 0 ? (
                <div className="text-xs text-[var(--text-muted)]">
                  {isAnalyzingPos
                    ? 'Stockfish 19 оценивает лучшие ответы против книги соперника...'
                    : 'Нет доступных оценок движка для этой позиции.'}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {soundCandidates.map((cand, idx) => {
                    const badge = bookStatusBadge(cand.bookStatus, cand.oppGamesCount, cand.oppWinRate);
                    return (
                      <button
                        key={cand.uci}
                        type="button"
                        disabled={isCheckingMove || isOpponentThinking}
                        onClick={() => handleUserMove(cand.from, cand.to, cand.promotion)}
                        className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-2 text-left text-xs transition hover:border-[var(--accent-primary)]"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`font-mono text-[10px] font-bold ${
                              idx === 0 ? 'text-emerald-400' : 'text-sky-400'
                            }`}
                          >
                            #{idx + 1}
                          </span>
                          <span className="font-chess font-bold text-[var(--text-primary)]">
                            {formatSan(cand.san, notation, userColor)}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                            {formatEval(cand.evalCpWhite, cand.evalMateWhite)}
                          </span>
                        </div>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Played branch + Clean ECO reference */}
          <div className="space-y-2 rounded-xl bg-[var(--bg-primary)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Разыгранная ветка
              </span>
              {ecoGuide.movesSan.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                  <BookOpen className="h-3 w-3" />
                  ECO:{' '}
                  <span className="font-chess text-[var(--text-secondary)]">
                    {ecoGuide.movesSan
                      .map(
                        (s, idx) =>
                          `${idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}.` : ''}${formatSan(
                            s,
                            notation,
                            idx % 2 === 0 ? 'w' : 'b'
                          )}`
                      )
                      .join(' ')}
                  </span>
                </span>
              )}
            </div>
            {history.length === 0 ? (
              <div className="text-xs text-[var(--text-muted)]">
                Начало партии — ждём первый ход {opponentColor === 'w' ? profile.name : 'белых'}.
              </div>
            ) : (
              <div className="font-chess flex flex-wrap gap-1.5 text-xs">
                {history.map((step, idx) => {
                  const num = idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : '';
                  const isAnti = step.tag === 'anti_out' || step.tag === 'anti_weak';
                  const isTwin = step.tag === 'twin';
                  return (
                    <span
                      key={`${step.ply}_${step.uci}`}
                      className={`rounded px-1.5 py-0.5 ${
                        isAnti
                          ? 'border border-emerald-500/40 bg-emerald-500/15 font-semibold text-emerald-300'
                          : isTwin
                            ? 'border border-sky-500/30 bg-sky-500/10 text-sky-200'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      }`}
                      title={
                        step.tag === 'anti_out'
                          ? 'Вывод соперника из его книги'
                          : step.tag === 'anti_weak'
                            ? `Увод в слабую ветку соперника (${step.oppWinRate ?? 0}%)`
                            : step.tag === 'twin'
                              ? 'Ответ двойника вне дебютной книги'
                              : undefined
                      }
                    >
                      {num}
                      {formatSan(step.san, notation, step.color)}
                    </span>
                  );
                })}
              </div>
            )}
          </div>

          {/* Transparent opponent book info */}
          {oppBookStatsForCurrent.length > 0 ? (
            <div className="text-[11px] text-[var(--text-muted)]">
              Ожидаемые ответы {profile.name} здесь:{' '}
              {oppBookStatsForCurrent
                .slice(0, 3)
                .map((b) => `${formatSan(b.san, notation, opponentColor)} (${b.count} · ${b.winRate}%)`)
                .join(', ')}
            </div>
          ) : turn === userColor && !completed ? (
            preparedUserBranches.length > 0 ? (
              <div className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                В базе {profile.name} здесь встречались:{' '}
                {preparedUserBranches
                  .slice(0, 4)
                  .map(
                    (b) =>
                      `${formatSan(b.userMoveSan, notation, userColor)} (${b.oppGamesCount} п. · ${b.oppWinRate}%)`
                  )
                  .join(', ')}
                . Остальные крепкие ходы выбьют его из книги.
              </div>
            ) : (
              <div className="text-[11px] text-emerald-400/90">
                Позиция вне дебютной базы {profile.name} — соперник уже выбит из подготовки.
              </div>
            )
          ) : (
            antiHitStep && (
              <div className="text-[11px] text-emerald-400/90">
                {profile.name} вне своей дебютной базы — дальнейшие ответы моделирует двойник.
              </div>
            )
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)] pt-3 sm:flex sm:flex-wrap sm:items-center sm:gap-2">
          <button
            type="button"
            onClick={() => setShowHint((v) => !v)}
            disabled={completed || turn !== userColor}
            className={`cf-btn px-2 text-xs ${showHint ? 'cf-chip-active' : ''}`}
          >
            <Lightbulb className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Подсказка SF</span>
          </button>
          <button
            type="button"
            aria-pressed={hangingCheck.active}
            onClick={hangingCheck.toggle}
            disabled={completed}
            title="Проверить фигуры под угрозой (подсказка на текущий ход)"
            className={`cf-btn px-2 text-xs ${hangingCheck.active ? 'cf-chip-active' : ''}`}
          >
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{hangingCheck.buttonLabel}</span>
          </button>
          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo || isCheckingMove}
            className="cf-btn px-2 text-xs"
            title="Вернуть последний ход и попробовать другой вариант"
          >
            <Undo2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Назад</span>
          </button>
          <button type="button" onClick={resetDrill} className="cf-btn px-2 text-xs">
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Сначала</span>
          </button>
          {canJumpToEco && (
            <button
              type="button"
              onClick={jumpToEcoPosition}
              disabled={isCheckingMove || isOpponentThinking}
              className="cf-btn col-span-2 px-2 text-xs sm:col-span-1"
              title={`Перейти сразу к позиции ${line.ecoCode}`}
            >
              <FastForward className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">К позиции {line.ecoCode}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onStartSparringFromPosition(fen, userColor)}
            className="cf-btn cf-btn-primary col-span-2 text-xs sm:ml-auto sm:w-auto"
          >
            <Swords className="h-3.5 w-3.5 shrink-0" />
            <span>Доиграть с двойником</span>
          </button>
        </div>
      </div>
    </div>
  );
};
