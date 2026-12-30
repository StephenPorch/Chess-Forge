import { Chess } from 'chess.js';
import type { GameRecord, MoveNode } from '../types/chess';
import { detectGameEco, loadEcoDictionary, normalizeFenKey } from '../chess/eco';
import { classifyAndExplainMove } from './explainer';
import { stockfish } from './stockfishClient';

export interface GameAnalysisProgress {
  completed: number;
  total: number;
  currentPly: number;
}

export interface AnalyzeGameOptions {
  depth?: number;
  onProgress?: (p: GameAnalysisProgress) => void;
  signal?: AbortSignal;
}

function uciToSanSingle(fen: string, uci?: string): string | undefined {
  if (!uci || uci.length < 4) return undefined;
  try {
    const c = new Chess(fen);
    const mv = c.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
    return mv?.san;
  } catch {
    return undefined;
  }
}

export async function analyzeFullGame(
  game: GameRecord,
  opts: AnalyzeGameOptions = {}
): Promise<GameRecord> {
  const depth = opts.depth ?? 12;
  const ecoDict = await loadEcoDictionary();
  const eco = game.eco ?? (await detectGameEco(game.nodes, game.mainlineIds));

  const total = game.mainlineIds.length;
  if (total === 0) {
    return { ...game, eco, analyzed: true };
  }

  const evals: Array<{
    cp?: number;
    mate?: number;
    bestMoveUci?: string;
    bestMoveSan?: string;
    bestLineSan?: string[];
  }> = [];

  for (let i = 0; i < total; i++) {
    if (opts.signal?.aborted) {
      throw new DOMException('Analysis aborted', 'AbortError');
    }
    const node = game.nodes[game.mainlineIds[i]];
    if (!node) {
      evals.push({});
      opts.onProgress?.({ completed: i + 1, total, currentPly: i });
      continue;
    }
    const res = await stockfish.analyzePosition(node.fen, {
      depth,
      multiPv: 1,
      signal: opts.signal,
    });
    if (opts.signal?.aborted) {
      throw new DOMException('Analysis aborted', 'AbortError');
    }

    const top = res.lines[0];
    const bestUci = res.bestMoveUci ?? top?.pvUci[0];
    evals.push({
      cp: top?.scoreCp,
      mate: top?.scoreMate,
      bestMoveUci: bestUci,
      bestMoveSan: top?.pvSan[0] ?? uciToSanSingle(node.fen, bestUci),
      bestLineSan: top?.pvSan.slice(0, 6),
    });

    opts.onProgress?.({ completed: i + 1, total, currentPly: node.ply });
  }

  const nextNodes: Record<string, MoveNode> = { ...game.nodes };
  const whiteAccList: number[] = [];
  const blackAccList: number[] = [];

  // Update root eval
  const rootId = game.mainlineIds[0];
  if (rootId && nextNodes[rootId] && evals[0]) {
    nextNodes[rootId] = {
      ...nextNodes[rootId],
      evalCp: evals[0].cp,
      evalMate: evals[0].mate,
      bestMoveUci: evals[0].bestMoveUci,
      bestMoveSan: evals[0].bestMoveSan,
      bestLineSan: evals[0].bestLineSan,
    };
  }

  for (let i = 1; i < total; i++) {
    const id = game.mainlineIds[i];
    const node = nextNodes[id];
    const before = evals[i - 1];
    const after = evals[i];
    if (!node || !before || !after) continue;

    const isBookMove = node.ply <= 18 && Boolean(ecoDict[normalizeFenKey(node.fen)]);

    const result = classifyAndExplainMove({
      node,
      evalBeforeCp: before.cp,
      evalBeforeMate: before.mate,
      evalAfterCp: after.cp,
      evalAfterMate: after.mate,
      bestMoveUci: before.bestMoveUci,
      bestMoveSan: before.bestMoveSan,
      isBookMove,
    });

    if (node.color === 'w') whiteAccList.push(result.accuracy);
    else blackAccList.push(result.accuracy);

    nextNodes[id] = {
      ...node,
      evalCp: after.cp,
      evalMate: after.mate,
      bestMoveUci: before.bestMoveUci,
      bestMoveSan: before.bestMoveSan,
      bestLineSan: before.bestLineSan,
      cpLoss: result.cpLoss,
      classification: result.classification,
      motifs: result.motifs,
      explanation: result.explanation,
    };
  }

  const avg = (arr: number[]) =>
    arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : undefined;

  return {
    ...game,
    eco,
    nodes: nextNodes,
    analyzed: true,
    whiteAccuracy: avg(whiteAccList),
    blackAccuracy: avg(blackAccList),
  };
}
