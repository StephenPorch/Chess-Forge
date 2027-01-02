import React, { useEffect, useRef } from 'react';
import type { GameRecord, MoveNode, NotationMode } from '../types/chess';
import { CLASSIFICATION_META, formatSan } from '../utils/notation';

interface MoveTreeProps {
  game: GameRecord;
  currentNodeId: string;
  notation: NotationMode;
  onSelectNode: (nodeId: string) => void;
}

const MoveChip: React.FC<{
  node: MoveNode;
  active: boolean;
  notation: NotationMode;
  showMoveNumber?: boolean;
  onClick: () => void;
}> = ({ node, active, notation, showMoveNumber, onClick }) => {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    const container = el?.closest('.cf-scroll') as HTMLElement | null;
    if (!el || !container) return;
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    if (eRect.top < cRect.top + 8 || eRect.bottom > cRect.bottom - 8) {
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const delta = eRect.top - cRect.top - cRect.height / 2 + eRect.height / 2;
      container.scrollTo({
        top: Math.max(0, container.scrollTop + delta),
        behavior: reduced ? 'auto' : 'smooth',
      });
    }
  }, [active]);

  const cls = node.classification ? CLASSIFICATION_META[node.classification] : undefined;
  const label = formatSan(node.san, notation, node.color);
  const numPrefix = showMoveNumber
    ? node.color === 'w'
      ? `${node.moveNumber}. `
      : `${node.moveNumber}... `
    : '';

  return (
    <button
      ref={ref}
      type="button"
      aria-current={active ? 'step' : undefined}
      onClick={onClick}
      className={`font-chess cf-num inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[13px] font-semibold transition-colors ${
        active
          ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-ink)] shadow-sm'
          : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      {numPrefix && (
        <span className={active ? 'opacity-80' : 'text-[var(--text-muted)]'}>{numPrefix}</span>
      )}
      <span>{label}</span>
      {cls && cls.symbol !== '·' && cls.symbol !== '✓' && (
        <span
          className="rounded px-1 text-[10px] font-extrabold leading-tight"
          style={{
            color: active ? 'var(--accent-primary-ink)' : cls.color,
            backgroundColor: active ? 'rgb(0 0 0 / 0.14)' : cls.bg,
          }}
        >
          {cls.symbol}
        </span>
      )}
    </button>
  );
};

export const MoveTree: React.FC<MoveTreeProps> = React.memo(
  ({ game, currentNodeId, notation, onSelectNode }) => {
    const visited = new Set<string>();
    const renderBranch = (startId: string, depth: number): React.ReactNode => {
      const items: React.ReactNode[] = [];
      let cursor: string | undefined = startId;
      let forceNum = true;

      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const node: MoveNode | undefined = game.nodes[cursor];
        if (!node) break;
        const parent: MoveNode | undefined = node.parentId ? game.nodes[node.parentId] : undefined;
        const siblings = parent && Array.isArray(parent.children) ? parent.children.slice(1) : [];
        const isMainSibling = parent && parent.children?.[0] === node.id;

        items.push(
          <React.Fragment key={node.id}>
            <MoveChip
              node={node}
              active={currentNodeId === node.id}
              notation={notation}
              showMoveNumber={forceNum || node.color === 'w'}
              onClick={() => onSelectNode(node.id)}
            />
            {node.comment && (
              <span className="mx-1 inline-block rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs italic text-[var(--text-secondary)]">
                {node.comment}
              </span>
            )}
            {isMainSibling && siblings.length > 0 && (
              <div className="my-1 ml-3 border-l-2 border-[var(--border-strong)] pl-2.5 text-xs">
                {siblings.map((sibId) => (
                  <div key={sibId} className="mb-1 flex flex-wrap items-center gap-0.5">
                    <span className="mr-1 text-[11px] text-[var(--text-muted)]">(</span>
                    {renderBranch(sibId, depth + 1)}
                    <span className="ml-0.5 text-[11px] text-[var(--text-muted)]">)</span>
                  </div>
                ))}
              </div>
            )}
          </React.Fragment>
        );

        forceNum = Boolean(node.comment) || (Boolean(isMainSibling) && siblings.length > 0);
        cursor = node.children[0];
      }

      return items;
    };

    const root = game.nodes[game.rootId];
    const firstMainId = root?.children[0];

    if (!firstMainId) {
      return (
        <div className="py-6 text-center text-xs text-[var(--text-muted)]">
          Сделайте ход на доске или загрузите PGN — здесь появится дерево вариантов
        </div>
      );
    }

    return (
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 leading-relaxed">
        {root.comment && (
          <div className="mb-1 w-full rounded bg-[var(--bg-elevated)] px-2 py-1 text-xs italic text-[var(--text-secondary)]">
            {root.comment}
          </div>
        )}
        {renderBranch(firstMainId, 0)}
        {game.result && game.result !== '*' && (
          <span className="cf-num ml-2 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-xs font-bold text-[var(--accent-primary)]">
            {game.result}
          </span>
        )}
      </div>
    );
  }
);
