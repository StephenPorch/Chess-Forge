import React from 'react';
import type { StyleDna } from '../types/scouting';

interface RadarChartProps {
  dna: StyleDna;
  compareDna?: StyleDna;
  size?: number;
}

const AXES: Array<{ key: keyof StyleDna; label: string; short: string }> = [
  { key: 'aggression', label: 'Агрессия', short: 'Агрес.' },
  { key: 'tacticalRisk', label: 'Такт. риск', short: 'Риск' },
  { key: 'repertoireWidth', label: 'Репертуар', short: 'Реперт.' },
  { key: 'endgameStability', label: 'Эндшпиль', short: 'Эндшп.' },
  { key: 'positional', label: 'Позиция', short: 'Позиц.' },
  { key: 'trades', label: 'Размены', short: 'Размен' },
];

export const RadarChart: React.FC<RadarChartProps> = ({ dna, compareDna, size = 280 }) => {
  // Generous viewBox padding so axis labels never clip at any viewport size
  const vbW = 340;
  const vbH = 290;
  const cx = vbW / 2;
  const cy = vbH / 2 + 2;
  const radius = 92;
  const rings = [25, 50, 75, 100];

  const pointAt = (index: number, pct: number) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / AXES.length;
    const r = (Math.max(6, Math.min(100, pct)) / 100) * radius;
    return {
      x: cx + r * Math.cos(angle),
      y: cy + r * Math.sin(angle),
    };
  };

  const toPoly = (vals: StyleDna) =>
    AXES.map((a, i) => {
      const p = pointAt(i, vals[a.key]);
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    }).join(' ');

  return (
    <svg
      viewBox={`0 0 ${vbW} ${vbH}`}
      className="mx-auto w-full select-none"
      style={{ maxWidth: `${size + 60}px` }}
      role="img"
      aria-label="Радар стиля игры по 6 осям"
    >
      {/* Concentric web polygons */}
      {rings.map((ring) => {
        const pts = AXES.map((_, i) => {
          const p = pointAt(i, ring);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        }).join(' ');
        return (
          <polygon
            key={ring}
            points={pts}
            fill={ring === 100 ? 'rgba(255,255,255,0.02)' : 'none'}
            stroke="var(--border-subtle)"
            strokeWidth={ring === 50 ? '1.1' : '0.8'}
            strokeDasharray={ring === 50 ? '3 3' : undefined}
          />
        );
      })}

      {/* Radial axes */}
      {AXES.map((_, i) => {
        const p = pointAt(i, 100);
        return (
          <line
            key={i}
            x1={cx}
            y1={cy}
            x2={p.x}
            y2={p.y}
            stroke="var(--border-subtle)"
            strokeWidth="0.9"
          />
        );
      })}

      {/* Optional comparison polygon */}
      {compareDna && (
        <polygon
          points={toPoly(compareDna)}
          fill="var(--accent-azure)"
          fillOpacity={0.16}
          stroke="var(--accent-azure)"
          strokeWidth="1.6"
          strokeDasharray="4 2"
        />
      )}

      {/* Primary Style DNA polygon */}
      <polygon
        points={toPoly(dna)}
        fill="var(--accent-primary)"
        fillOpacity={0.22}
        stroke="var(--accent-primary)"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />

      {/* Vertices & labels */}
      {AXES.map((axis, i) => {
        const val = dna[axis.key];
        const vp = pointAt(i, val);
        const angle = -Math.PI / 2 + (i * 2 * Math.PI) / AXES.length;
        const labelR = radius + 24;
        const lx = cx + labelR * Math.cos(angle);
        const ly = cy + labelR * Math.sin(angle);
        const anchor =
          Math.abs(Math.cos(angle)) < 0.2
            ? 'middle'
            : Math.cos(angle) > 0
              ? 'start'
              : 'end';
        const dy = Math.sin(angle) < -0.7 ? -6 : Math.sin(angle) > 0.7 ? 10 : 0;

        return (
          <g key={axis.key}>
            <circle
              cx={vp.x}
              cy={vp.y}
              r={3.8}
              fill="var(--accent-primary)"
              stroke="var(--bg-surface)"
              strokeWidth="1.5"
            />
            <text
              x={lx}
              y={ly + dy}
              textAnchor={anchor}
              dominantBaseline="middle"
              fill="var(--text-secondary)"
              fontSize="11.5"
              fontWeight="600"
            >
              {axis.label}
            </text>
            <text
              x={lx}
              y={ly + dy + 13}
              textAnchor={anchor}
              dominantBaseline="middle"
              fill="var(--accent-primary)"
              fontSize="11"
              fontWeight="700"
              fontFamily="ui-monospace, monospace"
            >
              {val}
            </text>
          </g>
        );
      })}
    </svg>
  );
};
