import React from 'react';
import type { Color } from '../types/chess';
import { evalToWinPercent, formatEval } from '../utils/notation';

interface EvalBarProps {
  evalCp?: number;
  evalMate?: number;
  orientation: Color;
  depth?: number;
}

export const EvalBar: React.FC<EvalBarProps> = ({ evalCp, evalMate, orientation, depth }) => {
  const whitePct = evalToWinPercent(evalCp, evalMate);
  const label = formatEval(evalCp, evalMate);
  const whiteAdvantage =
    (evalMate !== undefined && evalMate > 0) ||
    (evalMate === undefined && (evalCp ?? 0) >= 0);

  // When orientation is 'w', White bar fills from bottom; when 'b', White bar fills from top
  const topIsBlack = orientation === 'w';
  const topHeight = topIsBlack ? 100 - whitePct : whitePct;
  const labelAtTop = (whiteAdvantage && !topIsBlack) || (!whiteAdvantage && topIsBlack);

  return (
    <div
      className="relative flex w-4 shrink-0 select-none flex-col overflow-hidden rounded-md border border-[var(--border-strong)] bg-[#e8e4da] shadow-inner lg:w-7 lg:rounded-lg"
      title={`Оценка Stockfish: ${label}${depth ? ` (глубина ${depth})` : ''}`}
      aria-label={`Оценка позиции ${label}`}
    >
      {/* Top half fill */}
      <div
        className="w-full transition-[height] duration-300 ease-out motion-reduce:transition-none"
        style={{
          height: `${Math.max(2, Math.min(98, topHeight))}%`,
          backgroundColor: topIsBlack ? '#232730' : '#f1ede4',
        }}
      />
      {/* Bottom half fill */}
      <div
        className="w-full flex-1"
        style={{
          backgroundColor: topIsBlack ? '#f1ede4' : '#232730',
        }}
      />

      {/* Midline tick */}
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-[1px] bg-[var(--accent-primary)] opacity-50" />

      {/* Score text: vertical on compact 16px mobile bar, horizontal on 28px desktop bar */}
      <span
        className="cf-num pointer-events-none absolute inset-x-0 flex items-center justify-center font-mono text-[8.5px] font-extrabold leading-none [writing-mode:vertical-rl] lg:text-[10px] lg:[writing-mode:horizontal-tb]"
        style={{
          top: labelAtTop ? '5px' : undefined,
          bottom: !labelAtTop ? '5px' : undefined,
          color: whiteAdvantage ? '#15181e' : '#edf0f5',
        }}
      >
        {label}
      </span>
    </div>
  );
};
