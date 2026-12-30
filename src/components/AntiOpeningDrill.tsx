import React, { useEffect, useMemo, useState } from 'react';
import { Chess } from 'chess.js';
import { CheckCircle2, Lightbulb, RotateCcw, Sparkles } from 'lucide-react';
import type { BoardArrow, Color, NotationMode, OverlaySettings, PieceSymbol, Square } from '../types/chess';
import type { OpeningLineSummary, OpponentProfile } from '../types/scouting';
import { normalizeFenKey } from '../chess/eco';
import { formatSan } from '../utils/notation';
import { playChessSound } from '../utils/sound';
import { InteractiveBoard } from './InteractiveBoard';

interface AntiOpeningDrillProps {
  profile: OpponentProfile;
  line: OpeningLineSummary;
  notation: NotationMode;
  overlays: OverlaySettings;
  onStartSparringFromPosition: (fen: string, userColor: Color) => void;
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

/**
 * Interactive Anti-Opening trainer:
 * plays the opponent's profiled opening moves automatically and lets the user
 * practice their counter-moves along the target line (or branch freely to spar).
 */
export const AntiOpeningDrill: React.FC<AntiOpeningDrillProps> = ({
  profile,
  line,
  notation,
  overlays,
  onStartSparringFromPosition,
}) => {
  // User plays the OPPOSITE color of the profiled opponent!
  const userColor: Color = line.playerColor === 'w' ? 'b' : 'w';
  const [fen, setFen] = useState(START_FEN);
  const [plyIdx, setPlyIdx] = useState(0);
  const [lastMove, setLastMove] = useState<{ from: Square; to: Square } | undefined>(undefined);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'ok' | 'hint'; text: string }>({
    kind: 'info',
    text: `Вы играете ${userColor === 'w' ? 'белыми' : 'чёрными'} против линии ${line.ecoCode} (${profile.name}).`,
  });
  const [showHintArrow, setShowHintArrow] = useState(false);

  const expectedLineLength = Math.min(line.movesUci.length, 10);

  const resetDrill = () => {
    setFen(START_FEN);
    setPlyIdx(0);
    setLastMove(undefined);
    setShowHintArrow(false);
    setFeedback({
      kind: 'info',
      text: `Повторите контригру против ${line.ecoCode} ${line.ruName ?? line.name}.`,
    });
  };

  useEffect(() => {
    resetDrill();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line.id, profile.id]);

  // Auto-play opponent's move whenever it's opponent's turn and within line
  useEffect(() => {
    if (plyIdx >= expectedLineLength) return;
    const c = new Chess(fen);
    if (c.turn() !== line.playerColor) return;

    const timer = setTimeout(() => {
      const uci = line.movesUci[plyIdx];
      if (!uci || uci.length < 4) return;
      const from = uci.slice(0, 2) as Square;
      const to = uci.slice(2, 4) as Square;
      const promotion = uci[4] as PieceSymbol | undefined;
      try {
        const mv = c.move({ from, to, promotion });
        if (mv) {
          setFen(c.fen());
          setLastMove({ from, to });
          setPlyIdx((p) => p + 1);
          setShowHintArrow(false);
          playChessSound(mv.captured ? 'capture' : 'move', overlays.soundEnabled);
        }
      } catch {
        // ignore
      }
    }, 360);

    return () => clearTimeout(timer);
  }, [fen, plyIdx, expectedLineLength, line.playerColor, line.movesUci, overlays.soundEnabled]);

  const completed = plyIdx >= expectedLineLength;

  const bookStatsForCurrent = useMemo(() => {
    const book = line.playerColor === 'w' ? profile.openingBookWhite : profile.openingBookBlack;
    return book[normalizeFenKey(fen)] ?? [];
  }, [fen, line.playerColor, profile]);

  const hintArrows = useMemo<BoardArrow[]>(() => {
    if (!showHintArrow || completed) return [];
    const targetUci = line.movesUci[plyIdx];
    if (!targetUci || targetUci.length < 4) return [];
    return [
      {
        from: targetUci.slice(0, 2) as Square,
        to: targetUci.slice(2, 4) as Square,
        kind: 'plan',
      },
    ];
  }, [showHintArrow, completed, line.movesUci, plyIdx]);

  const handleUserMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    const c = new Chess(fen);
    if (c.turn() !== userColor) return;
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!mv) return;

    const uci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
    const expectedUci = line.movesUci[plyIdx];

    if (completed || !expectedUci || uci === expectedUci) {
      setFen(c.fen());
      setLastMove({ from, to });
      setPlyIdx((p) => p + 1);
      setShowHintArrow(false);
      playChessSound(plyIdx + 1 >= expectedLineLength ? 'success' : 'move', overlays.soundEnabled);
      if (plyIdx + 1 >= expectedLineLength) {
        setFeedback({
          kind: 'ok',
          text: 'Отлично! Ветка пройдена — можно закрепить позицию в живом спарринге с двойником.',
        });
      } else {
        setFeedback({
          kind: 'ok',
          text: `Точный ответ (${formatSan(mv.san, notation, userColor)}). Ждём типичный ответ соперника...`,
        });
      }
    } else {
      // Allow stepping into an alternative if user prefers, or guide back to target anti-line
      const expectedSan = line.movesSan[plyIdx] ?? expectedUci;
      playChessSound('blunder', overlays.soundEnabled);
      setShowHintArrow(true);
      setFeedback({
        kind: 'hint',
        text: `Сыграно ${formatSan(mv.san, notation, userColor)}. По целевой ветке анти-дебюта точнее ${formatSan(expectedSan, notation, userColor)} (показано синей стрелкой).`,
      });
    }
  };

  return (
    <div className="cf-card grid grid-cols-1 gap-5 p-4 lg:grid-cols-[minmax(0,440px)_1fr] lg:p-5">
      <div className="mx-auto w-full max-w-[440px]">
        <InteractiveBoard
          fen={fen}
          orientation={userColor}
          interactive={!completed}
          lastMove={lastMove}
          arrows={hintArrows}
          overlays={{ ...overlays, showControlHeatmap: false }}
          onMove={handleUserMove}
        />
      </div>

      <div className="flex flex-col justify-between gap-4">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-[var(--accent-primary-soft)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--accent-primary)]">
              {line.ecoCode}
            </span>
            <h3 className="text-sm font-semibold">{line.ruName ?? line.name}</h3>
          </div>

          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{line.antiPlan}</p>

          {/* Progress */}
          <div className="space-y-1.5">
            <div className="flex justify-between text-[11px] text-[var(--text-muted)]">
              <span>Прогресс ветки</span>
              <span className="font-mono font-semibold text-[var(--text-primary)]">
                {Math.min(plyIdx, expectedLineLength)} / {expectedLineLength} полуходов
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
              <div
                className="h-full bg-[var(--accent-emerald)] transition-all duration-300"
                style={{ width: `${(Math.min(plyIdx, expectedLineLength) / Math.max(1, expectedLineLength)) * 100}%` }}
              />
            </div>
          </div>

          {/* Feedback banner */}
          <div
            className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs leading-relaxed ${
              feedback.kind === 'ok'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : feedback.kind === 'hint'
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
            }`}
          >
            {feedback.kind === 'ok' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
            )}
            <span>{feedback.text}</span>
          </div>

          {/* Full target sequence preview */}
          <div className="rounded-xl bg-[var(--bg-primary)]/60 p-3">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Целевая последовательность
            </div>
            <div className="font-chess flex flex-wrap gap-1.5 text-xs">
              {line.movesSan.slice(0, expectedLineLength).map((san, idx) => {
                const isDone = idx < plyIdx;
                const isCur = idx === plyIdx;
                const num = idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : '';
                return (
                  <span
                    key={idx}
                    className={`rounded px-1.5 py-0.5 ${
                      isCur
                        ? 'bg-[var(--accent-primary-soft)] font-bold text-[var(--accent-primary)]'
                        : isDone
                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {num}
                    {isDone || showHintArrow ? formatSan(san, notation, idx % 2 === 0 ? 'w' : 'b') : '•••'}
                  </span>
                );
              })}
            </div>
          </div>

          {bookStatsForCurrent.length > 0 && (
            <div className="text-[11px] text-[var(--text-muted)]">
              Ожидаемые ответы {profile.name} здесь:{' '}
              {bookStatsForCurrent.slice(0, 3).map((b) => `${b.san} (${b.count})`).join(', ')}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
          <button
            type="button"
            onClick={() => setShowHintArrow(true)}
            disabled={completed}
            className="cf-btn text-xs"
          >
            <Lightbulb className="h-3.5 w-3.5" /> Подсказка
          </button>
          <button type="button" onClick={resetDrill} className="cf-btn text-xs">
            <RotateCcw className="h-3.5 w-3.5" /> Сначала
          </button>
          <button
            type="button"
            onClick={() => onStartSparringFromPosition(fen, userColor)}
            className="cf-btn cf-btn-primary ml-auto text-xs"
          >
            <Sparkles className="h-3.5 w-3.5" /> Доиграть с двойником
          </button>
        </div>
      </div>
    </div>
  );
};
