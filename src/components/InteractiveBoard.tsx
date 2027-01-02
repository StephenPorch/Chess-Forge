import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { X } from 'lucide-react';
import type {
  ArrowKind,
  BoardArrow,
  BoardCircle,
  Color,
  HangingPieceInfo,
  MoveClassification,
  OverlaySettings,
  PieceSymbol,
  Square,
  SquareControlInfo,
} from '../types/chess';
import { computeSquareControl, findHangingPieces } from '../chess/boardAnalysis';
import { CLASSIFICATION_META } from '../utils/notation';
import { useScreenWakeLock } from '../utils/useWakeLock';
import { ChessPieceSvg } from './ChessPieceSvg';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;

const ARROW_STYLES: Record<ArrowKind, { stroke: string; dash?: string; opacity: number }> = {
  best: { stroke: '#36b984', opacity: 0.88 },
  threat: { stroke: '#e55b5b', dash: '2.2 1.2', opacity: 0.88 },
  plan: { stroke: '#559df6', opacity: 0.82 },
  opponent: { stroke: '#dfa13e', opacity: 0.86 },
  user: { stroke: '#36b984', opacity: 0.84 },
};

export interface InteractiveBoardProps {
  fen: string;
  orientation?: Color;
  interactive?: boolean;
  lastMove?: { from: Square; to: Square };
  lastMoveClassification?: MoveClassification;
  arrows?: BoardArrow[];
  circles?: BoardCircle[];
  overlays: OverlaySettings;
  /** Keep screen awake via Screen Wake Lock API while this board is active/waiting. Defaults to `interactive`. */
  keepAwake?: boolean;
  onMove?: (from: Square, to: Square, promotion?: PieceSymbol) => void;
  onSquareClick?: (square: Square) => void;
}

function squareToCoords(sq: Square, orientation: Color): { x: number; y: number } {
  const fileIdx = sq.charCodeAt(0) - 97; // 0..7
  const rankIdx = 8 - parseInt(sq[1], 10); // 0..7 (rank 8 -> 0)
  const col = orientation === 'w' ? fileIdx : 7 - fileIdx;
  const row = orientation === 'w' ? rankIdx : 7 - rankIdx;
  return { x: col * 12.5 + 6.25, y: row * 12.5 + 6.25 };
}

function pointToSquare(
  clientX: number,
  clientY: number,
  rect: DOMRect,
  orientation: Color
): Square | null {
  const rx = clientX - rect.left;
  const ry = clientY - rect.top;
  if (rx < 0 || ry < 0 || rx >= rect.width || ry >= rect.height) return null;
  const col = Math.min(7, Math.max(0, Math.floor((rx / rect.width) * 8)));
  const row = Math.min(7, Math.max(0, Math.floor((ry / rect.height) * 8)));
  const fileIdx = orientation === 'w' ? col : 7 - col;
  const rankIdx = orientation === 'w' ? row : 7 - row;
  return `${FILES[fileIdx]}${RANKS[rankIdx]}` as Square;
}

export const InteractiveBoard: React.FC<InteractiveBoardProps> = ({
  fen,
  orientation = 'w',
  interactive = true,
  lastMove,
  lastMoveClassification,
  arrows = [],
  circles = [],
  overlays,
  keepAwake,
  onMove,
  onSquareClick,
}) => {
  useScreenWakeLock(keepAwake ?? interactive);

  const boardRef = useRef<HTMLDivElement>(null);
  const [selectedSq, setSelectedSq] = useState<Square | null>(null);
  const [checkmateDismissed, setCheckmateDismissed] = useState(false);
  const [pendingPromotion, setPendingPromotion] = useState<{
    from: Square;
    to: Square;
    color: Color;
  } | null>(null);

  // Dragging piece state (6px threshold prevents accidental touch drags on tap-to-move)
  const [dragState, setDragState] = useState<{
    from: Square;
    piece: { color: Color; type: PieceSymbol };
    startX: number;
    startY: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);

  // Right-click custom annotations (cleared on FEN change or left click)
  const [userArrows, setUserArrows] = useState<BoardArrow[]>([]);
  const [userCircles, setUserCircles] = useState<BoardCircle[]>([]);
  const rmbStartRef = useRef<{ sq: Square; color: string } | null>(null);

  useEffect(() => {
    setSelectedSq(null);
    setPendingPromotion(null);
    setDragState(null);
    setUserArrows([]);
    setUserCircles([]);
    setCheckmateDismissed(false);
    rmbStartRef.current = null;
  }, [fen]);

  useEffect(() => {
    if (!pendingPromotion) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPendingPromotion(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingPromotion]);

  const chessState = useMemo(() => {
    try {
      const c = new Chess(fen);
      const board = c.board();
      let checkSquare: Square | null = null;
      if (c.inCheck()) {
        const turn = c.turn();
        for (let r = 0; r < 8; r++) {
          for (let col = 0; col < 8; col++) {
            const p = board[r][col];
            if (p && p.type === 'k' && p.color === turn) {
              checkSquare = `${FILES[col]}${RANKS[r]}` as Square;
            }
          }
        }
      }
      const isCheckmate = c.isCheckmate();
      const winnerColor: Color | null = isCheckmate ? (c.turn() === 'w' ? 'b' : 'w') : null;
      return { chess: c, board, checkSquare, isCheckmate, winnerColor, turn: c.turn() as Color };
    } catch {
      const c = new Chess();
      return {
        chess: c,
        board: c.board(),
        checkSquare: null,
        isCheckmate: false,
        winnerColor: null as Color | null,
        turn: 'w' as Color,
      };
    }
  }, [fen]);

  const legalTargets = useMemo(() => {
    const map = new Map<Square, { isCapture: boolean; isPromotion: boolean }>();
    if (!interactive || !selectedSq) return map;
    const moves = chessState.chess.moves({ square: selectedSq, verbose: true });
    for (const m of moves) {
      map.set(m.to as Square, {
        isCapture: Boolean(m.captured),
        isPromotion: Boolean(m.promotion),
      });
    }
    return map;
  }, [chessState.chess, interactive, selectedSq]);

  const controlMap: Record<Square, SquareControlInfo> | null = useMemo(() => {
    if (!overlays.showControlHeatmap) return null;
    try {
      return computeSquareControl(fen);
    } catch {
      return null;
    }
  }, [fen, overlays.showControlHeatmap]);

  const hangingMap = useMemo(() => {
    const map = new Map<Square, HangingPieceInfo>();
    if (!overlays.showHangingPieces) return map;
    try {
      for (const h of findHangingPieces(fen)) {
        map.set(h.square, h);
      }
    } catch {
      // ignore invalid partial editor FEN
    }
    return map;
  }, [fen, overlays.showHangingPieces]);

  const attemptMove = (from: Square, to: Square) => {
    if (!onMove) return;
    const moves = chessState.chess.moves({ square: from, verbose: true });
    const match = moves.filter((m) => m.to === to);
    if (match.length === 0) return;
    if (match.some((m) => m.promotion)) {
      setPendingPromotion({ from, to, color: chessState.turn });
      setSelectedSq(null);
      return;
    }
    setSelectedSq(null);
    onMove(from, to);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sq = pointToSquare(e.clientX, e.clientY, rect, orientation);
    if (!sq) return;

    // Right-click drawing
    if (e.button === 2) {
      const color = e.shiftKey
        ? '#e55b5b'
        : e.altKey
          ? '#559df6'
          : e.ctrlKey
            ? '#dfa13e'
            : '#36b984';
      rmbStartRef.current = { sq, color };
      return;
    }

    if (e.button !== 0) return;

    // Left click clears temporary user RMB annotations
    if (userArrows.length) setUserArrows([]);
    if (userCircles.length) setUserCircles([]);

    if (onSquareClick && !interactive) {
      onSquareClick(sq);
      return;
    }
    if (!interactive) return;

    if (pendingPromotion) {
      setPendingPromotion(null);
      return;
    }

    // If clicking a legal destination for already selected square -> execute move
    if (selectedSq && legalTargets.has(sq)) {
      attemptMove(selectedSq, sq);
      return;
    }

    const piece = chessState.chess.get(sq);
    if (piece && piece.color === chessState.turn) {
      const startX = e.clientX - rect.left;
      const startY = e.clientY - rect.top;
      setSelectedSq(sq);
      setDragState({
        from: sq,
        piece: { color: piece.color as Color, type: piece.type as PieceSymbol },
        startX,
        startY,
        x: startX,
        y: startY,
        moved: false,
      });
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable on synthetic/cancelled pointers
      }
    } else {
      setSelectedSq(null);
      onSquareClick?.(sq);
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragState || !boardRef.current) return;
    const rect = boardRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setDragState((prev) => {
      if (!prev) return null;
      const moved = prev.moved || Math.hypot(x - prev.startX, y - prev.startY) >= 6;
      return {
        ...prev,
        x,
        y,
        moved,
      };
    });
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sq = pointToSquare(e.clientX, e.clientY, rect, orientation);

    // Finish RMB arrow or circle
    if (e.button === 2 && rmbStartRef.current) {
      const start = rmbStartRef.current;
      rmbStartRef.current = null;
      if (!sq) return;
      if (sq === start.sq) {
        setUserCircles((prev) => {
          const exists = prev.some((c) => c.square === sq);
          return exists ? prev.filter((c) => c.square !== sq) : [...prev, { square: sq, color: start.color }];
        });
      } else {
        setUserArrows((prev) => {
          const exists = prev.some((a) => a.from === start.sq && a.to === sq);
          return exists
            ? prev.filter((a) => !(a.from === start.sq && a.to === sq))
            : [...prev, { from: start.sq, to: sq, kind: 'user', color: start.color }];
        });
      }
      return;
    }

    if (dragState) {
      const from = dragState.from;
      const didDrag = dragState.moved;
      setDragState(null);
      if (didDrag && sq && sq !== from) {
        attemptMove(from, sq);
      }
    }
  };

  const handlePointerCancel = () => {
    setDragState(null);
    rmbStartRef.current = null;
  };

  const displayRanks = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];
  const displayFiles = orientation === 'w' ? [0, 1, 2, 3, 4, 5, 6, 7] : [7, 6, 5, 4, 3, 2, 1, 0];

  const allArrows = useMemo(() => [...arrows, ...userArrows], [arrows, userArrows]);
  const allCircles = useMemo(() => [...circles, ...userCircles], [circles, userCircles]);
  const checkmateKingInTopHalf = useMemo(() => {
    if (!chessState.checkSquare) return true;
    const rankIdx = 8 - parseInt(chessState.checkSquare[1], 10);
    const visRow = orientation === 'w' ? rankIdx : 7 - rankIdx;
    return visRow < 4;
  }, [chessState.checkSquare, orientation]);
  const badgeMeta =
    overlays.showMoveBadges && lastMove && lastMoveClassification
      ? CLASSIFICATION_META[lastMoveClassification]
      : undefined;

  return (
    <div
      ref={boardRef}
      role="region"
      aria-label="Шахматная доска"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
      onContextMenu={(e) => e.preventDefault()}
      className="relative aspect-square w-full select-none overflow-hidden rounded-xl border border-[var(--border-strong)] shadow-2xl"
      style={{ touchAction: 'pan-y' }}
    >
      {/* 8x8 Grid */}
      <div className="grid h-full w-full grid-cols-8 grid-rows-8">
        {displayRanks.map((r, visRow) =>
          displayFiles.map((c, visCol) => {
            const sq = `${FILES[c]}${RANKS[r]}` as Square;
            const isLight = (r + c) % 2 === 0;
            const piece = chessState.board[r][c];
            const isLast = lastMove && (lastMove.from === sq || lastMove.to === sq);
            const isSelected = selectedSq === sq;
            const isCheck = chessState.checkSquare === sq;
            const legal = legalTargets.get(sq);
            const hanging = hangingMap.get(sq);
            const ctrl = controlMap?.[sq];
            const isBeingDragged = dragState?.moved && dragState.from === sq;
            const isMovablePiece = Boolean(interactive && piece && piece.color === chessState.turn);

            let bg = isLight ? 'var(--sq-light)' : 'var(--sq-dark)';
            if (isLast) bg = isLight ? 'var(--sq-last-light)' : 'var(--sq-last-dark)';

            // Control heatmap overlay tint
            let heatBg: string | undefined;
            if (ctrl && ctrl.net !== 0) {
              const alpha = Math.min(0.42, 0.13 + Math.abs(ctrl.net) * 0.085);
              heatBg =
                ctrl.net > 0
                  ? `rgba(54, 185, 132, ${alpha})`
                  : `rgba(229, 91, 91, ${alpha})`;
            }

            return (
              <div
                key={sq}
                data-square={sq}
                className="relative flex items-center justify-center"
                style={{
                  backgroundColor: bg,
                  touchAction: isMovablePiece ? 'none' : undefined,
                }}
              >
                {/* Heatmap overlay */}
                {heatBg && (
                  <div
                    className="pointer-events-none absolute inset-0"
                    style={{ backgroundColor: heatBg }}
                  />
                )}

                {/* Control net mini-counter (bottom-left to avoid top-left rank & bottom-right file coords) */}
                {ctrl && ctrl.net !== 0 && (
                  <span
                    className="cf-num pointer-events-none absolute bottom-0.5 left-0.5 z-10 rounded px-1 font-mono text-[9px] font-bold leading-tight"
                    style={{
                      backgroundColor: ctrl.net > 0 ? 'rgba(20, 83, 45, 0.82)' : 'rgba(127, 29, 29, 0.82)',
                      color: '#fff',
                    }}
                  >
                    {ctrl.net > 0 ? `+${ctrl.net}` : ctrl.net}
                  </span>
                )}

                {/* Selected square */}
                {isSelected && (
                  <div
                    className="pointer-events-none absolute inset-0"
                    style={{ backgroundColor: 'var(--sq-select)' }}
                  />
                )}

                {/* Check radial glow */}
                {isCheck && (
                  <div
                    className="pointer-events-none absolute inset-0"
                    style={{
                      background:
                        'radial-gradient(circle, rgba(239,68,68,0.85) 0%, rgba(220,38,38,0.45) 55%, transparent 78%)',
                    }}
                  />
                )}

                {/* Checkmate # badge on defeated king square */}
                {isCheck && chessState.isCheckmate && (
                  <div
                    className="pointer-events-none absolute -right-0.5 -top-0.5 z-30 flex h-[30%] min-w-[30%] items-center justify-center rounded-full bg-[#dc2626] px-0.5 font-mono text-[10px] font-black text-white shadow-md ring-1 ring-white/80"
                    title="Мат"
                  >
                    #
                  </div>
                )}

                {/* Hanging piece warning ring */}
                {hanging && (
                  <div
                    className="pointer-events-none absolute inset-[3%] rounded-lg"
                    title={
                      hanging.severity === 'undefended'
                        ? `Незащищённая фигура (${hanging.attackers} атак)`
                        : hanging.severity === 'en-prise'
                          ? `Под боем младшей фигуры`
                          : `Перевес атак (${hanging.attackers} против ${hanging.defenders})`
                    }
                    style={{
                      border:
                        hanging.severity === 'undefended' || hanging.severity === 'en-prise'
                          ? '2.5px solid #ef4444'
                          : '2px dashed #f59e0b',
                      boxShadow:
                        hanging.severity === 'undefended' || hanging.severity === 'en-prise'
                          ? 'inset 0 0 10px rgba(239,68,68,0.45)'
                          : 'inset 0 0 8px rgba(245,158,11,0.35)',
                    }}
                  />
                )}

                {/* Piece */}
                {piece && !isBeingDragged && (
                  <ChessPieceSvg
                    color={piece.color as Color}
                    type={piece.type as PieceSymbol}
                    className="relative z-10 h-[86%] w-[86%]"
                  />
                )}

                {/* Legal target marker */}
                {legal && (
                  <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
                    {legal.isCapture ? (
                      <div className="h-[88%] w-[88%] rounded-full border-[5px] border-black/25" />
                    ) : (
                      <div className="h-[30%] w-[30%] rounded-full bg-black/25" />
                    )}
                  </div>
                )}

                {/* Move Classification Badge on destination square */}
                {badgeMeta && lastMove?.to === sq && (
                  <div
                    className="pointer-events-none absolute -right-0.5 -top-0.5 z-30 flex h-[28%] min-w-[28%] items-center justify-center rounded-full px-0.5 text-[10px] font-extrabold text-slate-950 shadow-md"
                    style={{ backgroundColor: badgeMeta.color }}
                    title={badgeMeta.label}
                  >
                    {badgeMeta.symbol}
                  </div>
                )}

                {/* Coordinates */}
                {overlays.showCoordinates && visCol === 0 && (
                  <span
                    className="cf-num pointer-events-none absolute left-1 top-0.5 z-10 font-mono text-[9px] font-bold leading-none opacity-80"
                    style={{ color: isLight ? 'var(--sq-dark)' : 'var(--sq-light)' }}
                  >
                    {RANKS[r]}
                  </span>
                )}
                {overlays.showCoordinates && visRow === 7 && (
                  <span
                    className="cf-num pointer-events-none absolute bottom-0.5 right-1 z-10 font-mono text-[9px] font-bold leading-none opacity-80"
                    style={{ color: isLight ? 'var(--sq-dark)' : 'var(--sq-light)' }}
                  >
                    {FILES[c]}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* SVG Overlay: Circles and Arrows */}
      <svg
        viewBox="0 0 100 100"
        className="pointer-events-none absolute inset-0 z-20 h-full w-full"
      >
        {allCircles.map((c, idx) => {
          const { x, y } = squareToCoords(c.square, orientation);
          return (
            <circle
              key={`c-${idx}-${c.square}`}
              cx={x}
              cy={y}
              r={5.3}
              fill="none"
              stroke={c.color}
              strokeWidth="0.95"
              opacity="0.88"
            />
          );
        })}

        {allArrows.map((a, idx) => {
          if (a.from === a.to) return null;
          const p1 = squareToCoords(a.from, orientation);
          const p2 = squareToCoords(a.to, orientation);
          const dx = p2.x - p1.x;
          const dy = p2.y - p1.y;
          const len = Math.hypot(dx, dy);
          if (len < 0.1) return null;

          const ux = dx / len;
          const uy = dy / len;
          const startX = p1.x + ux * 2.1;
          const startY = p1.y + uy * 2.1;
          const tipX = p2.x - ux * 1.4;
          const tipY = p2.y - uy * 1.4;
          const headLen = 3.6;
          const headHalf = 2.3;
          const baseX = tipX - ux * headLen;
          const baseY = tipY - uy * headLen;
          const px = -uy;
          const py = ux;

          const style = ARROW_STYLES[a.kind] ?? ARROW_STYLES.best;
          const color = a.color ?? style.stroke;

          return (
            <g key={`a-${idx}-${a.from}-${a.to}-${a.kind}`} opacity={style.opacity}>
              <line
                x1={startX}
                y1={startY}
                x2={baseX}
                y2={baseY}
                stroke={color}
                strokeWidth="1.95"
                strokeLinecap="round"
                strokeDasharray={style.dash}
              />
              <polygon
                points={`${tipX},${tipY} ${baseX + px * headHalf},${baseY + py * headHalf} ${baseX - px * headHalf},${baseY - py * headHalf}`}
                fill={color}
              />
            </g>
          );
        })}
      </svg>

      {/* Checkmate Banner Overlay on board (placed opposite the mated king so mate net stays unobstructed) */}
      {chessState.isCheckmate && !checkmateDismissed && (
        <div
          role="status"
          aria-live="assertive"
          onPointerDown={(e) => e.stopPropagation()}
          className={`pointer-events-none absolute inset-x-2.5 z-[25] flex justify-center ${
            checkmateKingInTopHalf ? 'bottom-2.5' : 'top-2.5'
          }`}
        >
          <div className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-[var(--accent-crimson)] bg-[var(--bg-surface)] px-3 py-1.5 shadow-2xl">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-crimson)] font-mono text-xs font-black text-white">
              #
            </span>
            <div className="min-w-0 leading-tight">
              <div className="text-xs font-extrabold text-[var(--text-primary)]">
                Мат! {chessState.winnerColor === 'w' ? 'Победа белых' : 'Победа чёрных'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCheckmateDismissed(true)}
              aria-label="Скрыть уведомление о мате"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Dragged floating piece */}
      {dragState?.moved && (
        <div
          className="pointer-events-none absolute z-40 h-[13.5%] w-[13.5%] -translate-x-1/2 -translate-y-1/2"
          style={{ left: dragState.x, top: dragState.y }}
        >
          <ChessPieceSvg
            color={dragState.piece.color}
            type={dragState.piece.type}
            className="h-full w-full scale-110"
          />
        </div>
      )}

      {/* Promotion Picker Overlay */}
      {pendingPromotion && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Выбор фигуры для превращения"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.target === e.currentTarget) {
              setPendingPromotion(null);
            }
          }}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px]"
        >
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="cf-card flex items-center gap-2 p-3 shadow-2xl"
          >
            {(
              [
                { p: 'q', label: 'Превратить в ферзя' },
                { p: 'r', label: 'Превратить в ладью' },
                { p: 'b', label: 'Превратить в слона' },
                { p: 'n', label: 'Превратить в коня' },
              ] as Array<{ p: PieceSymbol; label: string }>
            ).map(({ p, label }, idx) => (
              <button
                key={p}
                type="button"
                autoFocus={idx === 0}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => {
                  const { from, to } = pendingPromotion;
                  setPendingPromotion(null);
                  onMove?.(from, to, p);
                }}
                className="flex h-14 w-14 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] transition hover:scale-105 hover:border-[var(--accent-primary)]"
                aria-label={label}
              >
                <ChessPieceSvg color={pendingPromotion.color} type={p} className="h-11 w-11" />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
