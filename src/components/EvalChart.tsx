import React, { useMemo } from 'react';
import type { GameRecord } from '../types/chess';
import { CLASSIFICATION_META, evalToWinPercent } from '../utils/notation';

interface EvalChartProps {
  game: GameRecord;
  currentNodeId: string;
  onSelectNode: (nodeId: string) => void;
}

const WIDTH = 400;
const HEIGHT = 84;

export const EvalChart: React.FC<EvalChartProps> = React.memo(({ game, currentNodeId, onSelectNode }) => {
  const chartData = useMemo(() => {
    const points = game.mainlineIds.map((id, idx) => {
      const node = game.nodes[id];
      const hasEval = Boolean(node && (node.evalCp !== undefined || node.evalMate !== undefined));
      const pct = hasEval ? evalToWinPercent(node.evalCp, node.evalMate) : 50;
      return {
        id,
        idx,
        pct,
        hasEval,
        classification: node?.classification,
      };
    });
    const hasAnyEval = points.some((p) => p.hasEval);
    const stepX = WIDTH / Math.max(1, points.length - 1);
    const coords = points.map((p, i) => ({
      ...p,
      x: i * stepX,
      y: HEIGHT - (p.pct / 100) * HEIGHT,
    }));
    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L ${WIDTH} ${HEIGHT} L 0 ${HEIGHT} Z`;
    return { points, hasAnyEval, coords, linePath, areaPath };
  }, [game.mainlineIds, game.nodes]);

  const { points, hasAnyEval, coords, linePath, areaPath } = chartData;

  if (!hasAnyEval || points.length < 2) {
    return (
      <div className="flex h-20 items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] text-xs text-[var(--text-muted)]">
        Запустите «Анализ партии», чтобы построить график оценки и найти ошибки
      </div>
    );
  }

  const active = coords.find((c) => c.id === currentNodeId);

  return (
    <div className="relative overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#141820]">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-20 w-full cursor-pointer"
        preserveAspectRatio="none"
        role="img"
        aria-label="График оценки партии по ходам"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (rect.width <= 0) return;
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          const idx = Math.round(ratio * (points.length - 1));
          const hit = points[idx];
          if (hit) onSelectNode(hit.id);
        }}
      >
        {/* Balance midline */}
        <line x1={0} y1={HEIGHT / 2} x2={WIDTH} y2={HEIGHT / 2} stroke="rgba(255,255,255,0.16)" strokeWidth="1" />

        {/* White advantage fill */}
        <path d={areaPath} fill="rgba(235, 229, 214, 0.22)" />
        {/* Curve */}
        <path d={linePath} fill="none" stroke="#dfa13e" strokeWidth="1.8" />

        {/* Mistake / Blunder / Brilliant markers */}
        {coords.map((c) => {
          if (
            c.classification !== 'blunder' &&
            c.classification !== 'mistake' &&
            c.classification !== 'brilliant'
          ) {
            return null;
          }
          const col = CLASSIFICATION_META[c.classification]?.color ?? '#ef4444';
          return (
            <circle
              key={c.id}
              cx={c.x}
              cy={c.y}
              r={2.8}
              fill={col}
              stroke="#101318"
              strokeWidth="0.9"
            />
          );
        })}

        {/* Active ply indicator */}
        {active && (
          <g>
            <line
              x1={active.x}
              y1={0}
              x2={active.x}
              y2={HEIGHT}
              stroke="#559df6"
              strokeWidth="1.4"
              strokeDasharray="2 2"
            />
            <circle cx={active.x} cy={active.y} r={3.5} fill="#559df6" stroke="#fff" strokeWidth="1" />
          </g>
        )}
      </svg>
    </div>
  );
});
