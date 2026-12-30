import { Chess } from 'chess.js';
import type { GameRecord } from '../types/chess';
import type { TacticPuzzle } from '../types/training';

function isLegalUciMove(fen: string, uci: string): boolean {
  if (!fen || !uci || uci.length < 4) return false;
  try {
    const c = new Chess(fen);
    if (c.isGameOver()) return false;
    const mv = c.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
    return Boolean(mv);
  } catch {
    return false;
  }
}

/**
 * Extracts playable, chess.js-validated tactical puzzles from mistakes/blunders
 * in an analyzed GameRecord. Each puzzle starts right BEFORE the bad move,
 * challenging the player to find Stockfish's best move.
 */
export function extractBlunderPuzzlesFromGame(
  game: GameRecord,
  minCpLoss = 140
): TacticPuzzle[] {
  if (!game?.analyzed || !Array.isArray(game.mainlineIds)) return [];
  const threshold = Number.isFinite(minCpLoss) && minCpLoss > 0 ? minCpLoss : 140;
  const out: TacticPuzzle[] = [];
  const seenPositions = new Set<string>();

  for (let i = 1; i < game.mainlineIds.length; i++) {
    const node = game.nodes[game.mainlineIds[i]];
    if (!node || !node.bestMoveUci || !node.fenBefore) continue;
    const cpLoss = node.cpLoss !== undefined && Number.isFinite(node.cpLoss) ? node.cpLoss : 0;
    if (cpLoss < threshold) continue;

    // Never generate a puzzle where the "solution" equals the blunder move itself
    if (node.bestMoveUci === node.uci) continue;

    // Validate FEN & move legality so corrupted/stale engine lines never produce unsolvable puzzles
    if (!isLegalUciMove(node.fenBefore, node.bestMoveUci)) continue;

    // Deduplicate identical (position, solution) pairs within the same game
    const dedupKey = `${node.fenBefore}|${node.bestMoveUci}`;
    if (seenPositions.has(dedupKey)) continue;
    seenPositions.add(dedupKey);

    // Estimate puzzle rating loosely from cpLoss (huge obvious blunders ~1150, subtle tactical misses ~1650)
    const rating = cpLoss >= 350 ? 1150 : cpLoss >= 220 ? 1400 : 1650;

    out.push({
      id: `pgn_${game.id}_ply${node.ply}`,
      fen: node.fenBefore,
      moves: [node.bestMoveUci],
      hasSetupMove: false,
      rating,
      themes: ['pgnBlunder'],
      source: 'pgn_blunder',
      label: `${game.title} · ход ${node.moveNumber}${node.color === 'b' ? '...' : '.'} (в партии: ${node.san})`,
    });
  }

  return out;
}
