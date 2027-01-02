import { useCallback, useEffect, useMemo, useState } from 'react';
import { findHangingPieces } from '../chess/boardAnalysis';

export interface HangingCheckState {
  active: boolean;
  count: number;
  buttonLabel: string;
  toggle: () => void;
  reset: () => void;
}

/**
 * Per-position opt-in toggle for highlighting hanging / threatened pieces.
 * Always starts disabled and auto-resets whenever FEN changes so pieces under
 * threat are never spoiled in live games, tactics, studies, openings, or lessons.
 */
export function useHangingCheck(fen: string): HangingCheckState {
  const [active, setActive] = useState(false);

  useEffect(() => {
    setActive(false);
  }, [fen]);

  const count = useMemo(() => {
    if (!active || !fen) return 0;
    try {
      return findHangingPieces(fen).length;
    } catch {
      return 0;
    }
  }, [active, fen]);

  const toggle = useCallback(() => {
    setActive((v) => !v);
  }, []);

  const reset = useCallback(() => {
    setActive(false);
  }, []);

  const buttonLabel = !active ? 'Угрозы' : count > 0 ? `Угрозы (${count})` : 'Угроз нет';

  return { active, count, buttonLabel, toggle, reset };
}
