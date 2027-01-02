import React, { useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import { ArrowRight, CheckCircle2, ChevronDown, Eraser, RotateCcw, Trash2, AlertCircle } from 'lucide-react';
import type { Color, GameRecord, PieceSymbol, Square, UserPreferences } from '../types/chess';
import { createEmptyGame } from '../chess/pgnParser';
import { ChessPieceSvg } from '../components/ChessPieceSvg';

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'] as const;
const PIECES: PieceSymbol[] = ['k', 'q', 'r', 'b', 'n', 'p'];

type Brush = { color: Color; type: PieceSymbol } | 'erase';

interface BoardEditorPageProps {
  prefs: UserPreferences;
  onOpenInAnalyzer: (game: GameRecord) => void;
}

function emptyGrid(): ({ color: Color; type: PieceSymbol } | null)[][] {
  return Array.from({ length: 8 }, () => Array(8).fill(null));
}

function fenToGrid(fen: string): ({ color: Color; type: PieceSymbol } | null)[][] {
  const g = emptyGrid();
  const rows = fen.split(' ')[0]?.split('/') ?? [];
  for (let r = 0; r < 8 && r < rows.length; r++) {
    let c = 0;
    for (const ch of rows[r]) {
      if (/\d/.test(ch)) {
        c += parseInt(ch, 10);
      } else if (c < 8) {
        const isW = ch === ch.toUpperCase();
        g[r][c] = { color: isW ? 'w' : 'b', type: ch.toLowerCase() as PieceSymbol };
        c++;
      }
    }
  }
  return g;
}

function gridToFen(
  grid: ({ color: Color; type: PieceSymbol } | null)[][],
  turn: Color,
  castling: { K: boolean; Q: boolean; k: boolean; q: boolean }
): string {
  const rows: string[] = [];
  for (let r = 0; r < 8; r++) {
    let empty = 0;
    let rowStr = '';
    for (let c = 0; c < 8; c++) {
      const cell = grid[r][c];
      if (!cell) {
        empty++;
      } else {
        if (empty > 0) {
          rowStr += String(empty);
          empty = 0;
        }
        rowStr += cell.color === 'w' ? cell.type.toUpperCase() : cell.type;
      }
    }
    if (empty > 0) rowStr += String(empty);
    rows.push(rowStr);
  }
  const cast =
    `${castling.K ? 'K' : ''}${castling.Q ? 'Q' : ''}${castling.k ? 'k' : ''}${castling.q ? 'q' : ''}` ||
    '-';
  return `${rows.join('/')} ${turn} ${cast} - 0 1`;
}

export const BoardEditorPage: React.FC<BoardEditorPageProps> = ({ onOpenInAnalyzer }) => {
  const [grid, setGrid] = useState(() =>
    fenToGrid('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
  );
  const [turn, setTurn] = useState<Color>('w');
  const [castling, setCastling] = useState({ K: true, Q: true, k: true, q: true });
  const [brush, setBrush] = useState<Brush>({ color: 'w', type: 'q' });
  const [fenInput, setFenInput] = useState('');
  const paramsRef = useRef<HTMLDivElement>(null);

  const fen = useMemo(() => gridToFen(grid, turn, castling), [grid, turn, castling]);

  const validation = useMemo(() => {
    let wk = 0;
    let bk = 0;
    let badPawn = false;
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const cell = grid[r][c];
        if (!cell) continue;
        if (cell.type === 'k') {
          if (cell.color === 'w') wk++;
          else bk++;
        }
        if (cell.type === 'p' && (r === 0 || r === 7)) badPawn = true;
      }
    }
    if (wk !== 1 || bk !== 1) return { ok: false, reason: 'На доске должно быть ровно по одному королю каждого цвета.' };
    if (badPawn) return { ok: false, reason: 'Пешки не могут стоять на 1-й или 8-й горизонтали.' };
    try {
      new Chess(fen);
      return { ok: true, reason: 'Позиция корректна' };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : 'Некорректная позиция' };
    }
  }, [grid, fen]);

  const paintCell = (r: number, c: number) => {
    setGrid((prev) => {
      const next = prev.map((row) => row.slice());
      if (brush === 'erase') {
        next[r][c] = null;
      } else {
        // Ensure only one king per side if placing a king
        if (brush.type === 'k') {
          for (let rr = 0; rr < 8; rr++) {
            for (let cc = 0; cc < 8; cc++) {
              if (next[rr][cc]?.color === brush.color && next[rr][cc]?.type === 'k') {
                next[rr][cc] = null;
              }
            }
          }
        }
        const cur = next[r][c];
        if (cur && cur.color === brush.color && cur.type === brush.type) {
          next[r][c] = null;
        } else {
          next[r][c] = { ...brush };
        }
      }
      return next;
    });
  };

  const applyPreset = (presetFen: string, cFlags = { K: false, Q: false, k: false, q: false }) => {
    setGrid(fenToGrid(presetFen));
    setTurn(presetFen.split(' ')[1] === 'b' ? 'b' : 'w');
    setCastling(cFlags);
  };

  const handleLoadFenInput = () => {
    if (!fenInput.trim()) return;
    const parts = fenInput.trim().split(/\s+/);
    setGrid(fenToGrid(fenInput.trim()));
    setTurn(parts[1] === 'b' ? 'b' : 'w');
    const cStr = parts[2] ?? '-';
    setCastling({
      K: cStr.includes('K'),
      Q: cStr.includes('Q'),
      k: cStr.includes('k'),
      q: cStr.includes('q'),
    });
  };

  return (
    <div className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-4 px-2.5 py-2 sm:gap-5 sm:p-4 lg:grid-cols-[minmax(0,520px)_1fr] lg:p-6">
      {/* Editor Board (first screen on mobile includes quick piece palette + presets + CTA) */}
      <div className="cf-mobile-stage flex min-w-0 flex-col space-y-2 lg:space-y-3">
        <div className="mx-auto aspect-square w-full max-w-[340px] overflow-hidden rounded-xl border border-[var(--border-strong)] shadow-2xl select-none lg:max-w-none">
          <div className="grid h-full w-full grid-cols-8 grid-rows-8">
            {Array.from({ length: 8 }).map((_, r) =>
              Array.from({ length: 8 }).map((__, c) => {
                const isLight = (r + c) % 2 === 0;
                const sq = `${FILES[c]}${RANKS[r]}` as Square;
                const cell = grid[r][c];
                return (
                  <button
                    key={sq}
                    type="button"
                    onClick={() => paintCell(r, c)}
                    className="relative flex items-center justify-center transition hover:brightness-110"
                    style={{ backgroundColor: isLight ? 'var(--sq-light)' : 'var(--sq-dark)' }}
                    title={sq}
                  >
                    {cell && (
                      <ChessPieceSvg color={cell.color} type={cell.type} className="h-[85%] w-[85%]" />
                    )}
                    {c === 0 && (
                      <span
                        className="cf-num pointer-events-none absolute left-1 top-0.5 font-mono text-[9px] font-bold opacity-75"
                        style={{ color: isLight ? 'var(--sq-dark)' : 'var(--sq-light)' }}
                      >
                        {RANKS[r]}
                      </span>
                    )}
                    {r === 7 && (
                      <span
                        className="cf-num pointer-events-none absolute bottom-0.5 right-1 font-mono text-[9px] font-bold opacity-75"
                        style={{ color: isLight ? 'var(--sq-dark)' : 'var(--sq-light)' }}
                      >
                        {FILES[c]}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Desktop preset row */}
        <div className="hidden grid-cols-3 gap-2 lg:grid">
          <button
            type="button"
            onClick={() =>
              applyPreset('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', {
                K: true,
                Q: true,
                k: true,
                q: true,
              })
            }
            className="cf-btn text-xs"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" /> Начальная
          </button>
          <button
            type="button"
            onClick={() => applyPreset('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1')}
            className="cf-btn text-xs"
          >
            Эндшпиль Кр+П
          </button>
          <button
            type="button"
            onClick={() => applyPreset('8/8/8/8/8/8/8/8 w - - 0 1')}
            className="cf-btn text-xs"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" /> Очистить
          </button>
        </div>

        {/* Mobile Quick Piece Palette + Balanced Controls (all fit above dock on 390x780) */}
        <div className="space-y-2 lg:hidden">
          {(['w', 'b'] as Color[]).map((col) => (
            <div key={col} className="grid grid-cols-6 gap-1.5">
              {PIECES.map((type) => {
                const active = brush !== 'erase' && brush.color === col && brush.type === type;
                return (
                  <button
                    key={type}
                    type="button"
                    aria-label={`${col === 'w' ? 'Белая' : 'Чёрная'} фигура ${type.toUpperCase()}`}
                    aria-pressed={active}
                    onClick={() => setBrush({ color: col, type })}
                    className={`flex h-10 items-center justify-center rounded-xl border transition ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]'
                    }`}
                  >
                    <ChessPieceSvg color={col} type={type} className="h-8 w-8" />
                  </button>
                );
              })}
            </div>
          ))}

          <div className="grid grid-cols-4 gap-1.5">
            <button
              type="button"
              aria-pressed={brush === 'erase'}
              onClick={() => setBrush('erase')}
              className={`cf-btn gap-1 px-1.5 text-xs ${brush === 'erase' ? 'cf-chip-active' : ''}`}
            >
              <Eraser className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Ластик</span>
            </button>
            <button
              type="button"
              onClick={() =>
                applyPreset('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', {
                  K: true,
                  Q: true,
                  k: true,
                  q: true,
                })
              }
              className="cf-btn gap-1 px-1.5 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Старт</span>
            </button>
            <button
              type="button"
              onClick={() => applyPreset('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1')}
              className="cf-btn px-1.5 text-xs"
            >
              <span className="truncate">Кр+П</span>
            </button>
            <button
              type="button"
              onClick={() => applyPreset('8/8/8/8/8/8/8/8 w - - 0 1')}
              className="cf-btn gap-1 px-1.5 text-xs"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Пусто</span>
            </button>
          </div>

          {!validation.ok && (
            <div className="flex items-center gap-2 rounded-xl border border-[var(--accent-crimson)] bg-[var(--accent-crimson-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
              <AlertCircle className="h-4 w-4 shrink-0 text-[var(--accent-crimson)]" />
              <span className="truncate">{validation.reason}</span>
            </div>
          )}

          <button
            type="button"
            disabled={!validation.ok}
            onClick={() => onOpenInAnalyzer(createEmptyGame(fen, 'Позиция из редактора'))}
            className="cf-btn cf-btn-primary w-full text-xs"
          >
            <span>Открыть в Анализе со Stockfish</span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => paramsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            className="mt-auto flex w-full items-center justify-center gap-1 pt-1 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
          >
            <span>Очередь хода, рокировка и FEN</span>
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Palette (Desktop) & Parameters (All) */}
      <div ref={paramsRef} className="cf-card flex scroll-mt-14 flex-col gap-4 p-4">
        <div className="hidden lg:block">
          <h1 className="font-display text-xl font-semibold">Редактор позиции</h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Выберите фигуру и нажимайте на клетки доски. Повторное нажатие той же фигурой убирает её.
          </p>
        </div>

        <div className="hidden space-y-4 lg:block">
          {(['w', 'b'] as Color[]).map((col) => (
            <div key={col}>
              <div className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">
                {col === 'w' ? 'Белые фигуры' : 'Чёрные фигуры'}
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {PIECES.map((type) => {
                  const active = brush !== 'erase' && brush.color === col && brush.type === type;
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() => setBrush({ color: col, type })}
                      className={`flex h-12 items-center justify-center rounded-xl border transition ${
                        active
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <ChessPieceSvg color={col} type={type} className="h-9 w-9" />
                    </button>
                  );
                })}
              </div>
            </div>
          ))}

          <button
            type="button"
            onClick={() => setBrush('erase')}
            className={`cf-btn w-full ${brush === 'erase' ? 'cf-chip-active' : ''}`}
          >
            <Eraser className="h-4 w-4" /> Ластик (удалять фигуры)
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:border-t lg:border-[var(--border-subtle)] lg:pt-3">
          <div>
            <div className="mb-1 text-xs font-medium text-[var(--text-secondary)]">Очередь хода</div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setTurn('w')}
                className={`cf-btn flex-1 px-2 text-xs ${turn === 'w' ? 'cf-chip-active' : ''}`}
              >
                Белые
              </button>
              <button
                type="button"
                onClick={() => setTurn('b')}
                className={`cf-btn flex-1 px-2 text-xs ${turn === 'b' ? 'cf-chip-active' : ''}`}
              >
                Чёрные
              </button>
            </div>
          </div>

          <div>
            <div className="mb-1 text-xs font-medium text-[var(--text-secondary)]">Рокировки</div>
            <div className="flex gap-1">
              {(['K', 'Q', 'k', 'q'] as const).map((flag) => (
                <button
                  key={flag}
                  type="button"
                  onClick={() => setCastling((c) => ({ ...c, [flag]: !c[flag] }))}
                  className={`cf-btn flex-1 px-0 font-mono text-xs ${castling[flag] ? 'cf-chip-active' : ''}`}
                >
                  {flag}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Live FEN */}
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[var(--text-secondary)]">Текущий FEN</div>
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] p-2 font-mono text-[11px] break-all text-[var(--text-secondary)]">
            {fen}
          </div>
          <div className="flex flex-wrap gap-1.5 sm:flex-nowrap">
            <input
              type="text"
              value={fenInput}
              onChange={(e) => setFenInput(e.target.value)}
              placeholder="Вставить FEN для загрузки..."
              className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-1.5 font-mono text-xs outline-none focus:border-[var(--accent-primary)] lg:min-h-[36px]"
            />
            <button type="button" onClick={handleLoadFenInput} className="cf-btn shrink-0 text-xs">
              Применить
            </button>
          </div>
        </div>

        {/* Validation + CTA */}
        <div
          className={`flex items-center gap-2 rounded-lg border p-2.5 text-xs ${
            validation.ok
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
              : 'border-red-500/40 bg-red-500/10 text-red-400'
          }`}
        >
          {validation.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
          <span>{validation.reason}</span>
        </div>

        <button
          type="button"
          disabled={!validation.ok}
          onClick={() => onOpenInAnalyzer(createEmptyGame(fen, 'Позиция из редактора'))}
          className="cf-btn cf-btn-primary mt-auto w-full py-2.5"
        >
          Открыть в анализаторе со Stockfish
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};
