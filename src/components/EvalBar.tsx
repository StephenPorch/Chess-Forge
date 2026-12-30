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
  const whiteAdvantage = (evalMate !== undefined && evalMate > 0) || (evalMate === undefined && (evalCp ?? 0) >= 0);

  // When orientation is 'w', White bar fills from bottom; when 'b', White bar fills from top
  const topIsBlack = orientation === 'w';
  const topHeight = topIsBlack ? 100 - whitePct : whitePct;

  return (
    <div
      className="relative flex w-7 shrink-0 flex-col overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[#e8e4da] shadow-inner select-none"
      title={`Оценка Stockfish: ${label}${depth ? ` (глубина ${depth})` : ''}`}
      aria-label={`Оценка позиции ${label}`}
    >
      {/* Top half fill */}
      <div
        className="w-full transition-[height] duration-300 ease-out"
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
      <div className="pointer-events-none absolute inset-x-0 top-1/2 h-[1px] bg-amber-500/45" />

      {/* Score text */}
      <span
        className="pointer-events-none absolute inset-x-0 text-center font-mono text-[10px] font-bold leading-none"
        style={{
          top: (whiteAdvantage && !topIsBlack) || (!whiteAdvantage && topIsBlack) ? '6px' : undefined,
          bottom: (whiteAdvantage && topIsBlack) || (!whiteAdvantage && !topIsBlack) ? '6px' : undefined,
          color: whiteAdvantage ? '#15181e' : '#edf0f5',
        }}
      >
        {label}
      </span>
    </div>
  );
};
