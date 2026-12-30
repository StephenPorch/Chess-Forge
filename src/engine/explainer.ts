import { Chess } from 'chess.js';
import type { Color, MoveClassification, MoveNode, PieceSymbol, Square } from '../types/chess';
import {
  detectMoveMotifs,
  findHangingPieces,
  PIECE_NAME_RU,
  PIECE_NAME_RU_ACC,
  PIECE_VALUE,
} from '../chess/boardAnalysis';
import { evalToWinPercent } from '../utils/notation';

export interface ClassifyInput {
  node: MoveNode;
  evalBeforeCp?: number;
  evalBeforeMate?: number;
  evalAfterCp?: number;
  evalAfterMate?: number;
  bestMoveUci?: string;
  bestMoveSan?: string;
  isBookMove?: boolean;
}

export interface ClassifyOutput {
  classification: MoveClassification;
  cpLoss: number;
  accuracy: number;
  motifs: string[];
  explanation: string;
}

function scoreForMover(color: Color, cp?: number, mate?: number): number {
  const sign = color === 'w' ? 1 : -1;
  if (mate !== undefined && Number.isFinite(mate) && mate !== 0) {
    return mate * sign > 0 ? 1500 : -1500;
  }
  const safeCp = cp !== undefined && Number.isFinite(cp) ? cp : 0;
  return safeCp * sign;
}

export function classifyAndExplainMove(input: ClassifyInput): ClassifyOutput {
  const {
    node,
    evalBeforeCp,
    evalBeforeMate,
    evalAfterCp,
    evalAfterMate,
    bestMoveUci,
    bestMoveSan,
    isBookMove,
  } = input;

  const motifs = detectMoveMotifs(node.fenBefore, node.uci, node.fen);
  const sign = node.color === 'w' ? 1 : -1;

  // Win probability from mover's perspective
  const whiteWinBefore = evalToWinPercent(evalBeforeCp, evalBeforeMate);
  const whiteWinAfter = evalToWinPercent(evalAfterCp, evalAfterMate);
  const moverWinBefore = node.color === 'w' ? whiteWinBefore : 100 - whiteWinBefore;
  const moverWinAfter = node.color === 'w' ? whiteWinAfter : 100 - whiteWinAfter;
  const winDrop = Math.max(0, moverWinBefore - moverWinAfter);

  const moverCpBefore = scoreForMover(node.color, evalBeforeCp, evalBeforeMate);
  const moverCpAfter = scoreForMover(node.color, evalAfterCp, evalAfterMate);
  const cpLoss = Math.max(0, Math.round(moverCpBefore - moverCpAfter));
  const accuracy = Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * winDrop) - 3.1669));

  const isExactBest = Boolean(bestMoveUci && node.uci === bestMoveUci);

  // Detect material sacrifice that keeps/improves evaluation -> brilliant candidate
  let isSacrifice = false;
  if (node.from && node.to) {
    try {
      const before = new Chess(node.fenBefore);
      const moving = before.get(node.from);
      const captured = before.get(node.to);
      const hangingNow = findHangingPieces(node.fen).some(
        (h) => h.square === node.to && h.color === node.color && (h.severity === 'undefended' || h.severity === 'en-prise')
      );
      if (
        moving &&
        moving.type !== 'p' &&
        moving.type !== 'k' &&
        hangingNow &&
        (!captured || PIECE_VALUE[captured.type as PieceSymbol] < PIECE_VALUE[moving.type as PieceSymbol])
      ) {
        isSacrifice = true;
      }
    } catch {
      // ignore invalid FEN
    }
  }

  let classification: MoveClassification;
  if (isBookMove && cpLoss <= 60) {
    classification = 'book';
  } else if (isExactBest && isSacrifice && moverCpAfter >= -40 && node.ply > 6) {
    classification = 'brilliant';
  } else if (isExactBest || (cpLoss <= 12 && winDrop <= 1.5)) {
    classification = 'best';
  } else if (winDrop <= 4 && cpLoss <= 35) {
    classification = 'excellent';
  } else if (winDrop <= 8.5 && cpLoss <= 75) {
    classification = 'good';
  } else if (winDrop <= 15 && cpLoss <= 160) {
    classification = 'inaccuracy';
  } else if (winDrop <= 25 && cpLoss <= 300) {
    classification = 'mistake';
  } else {
    classification = 'blunder';
  }

  // Upgrade mate transitions cleanly
  const missedMate = evalBeforeMate !== undefined && evalBeforeMate * sign > 0 && !(evalAfterMate !== undefined && evalAfterMate * sign > 0);
  const allowedMate = evalAfterMate !== undefined && evalAfterMate * sign < 0 && !(evalBeforeMate !== undefined && evalBeforeMate * sign < 0);

  if (allowedMate) {
    classification = 'blunder';
  } else if (missedMate && moverCpAfter < 300) {
    classification = 'blunder';
  } else if (missedMate && classification !== 'blunder') {
    classification = 'mistake';
  }

  // Build concise, factual Russian explanation
  const explanation = buildExplanation({
    node,
    classification,
    cpLoss,
    motifs,
    bestMoveSan,
    missedMate,
    allowedMate,
    evalBeforeMate,
    evalAfterMate,
    isSacrifice,
  });

  return {
    classification,
    cpLoss,
    accuracy,
    motifs,
    explanation,
  };
}

function buildExplanation(ctx: {
  node: MoveNode;
  classification: MoveClassification;
  cpLoss: number;
  motifs: string[];
  bestMoveSan?: string;
  missedMate: boolean;
  allowedMate: boolean;
  evalBeforeMate?: number;
  evalAfterMate?: number;
  isSacrifice: boolean;
}): string {
  const {
    node,
    classification,
    cpLoss,
    motifs,
    bestMoveSan,
    missedMate,
    allowedMate,
    evalBeforeMate,
    evalAfterMate,
    isSacrifice,
  } = ctx;

  if (motifs.includes('Мат')) {
    return 'Финальный матовый удар — партия завершена.';
  }

  if (classification === 'book') {
    return 'Теоретический дебютный ход по базе ECO.';
  }

  if (allowedMate) {
    const m = Math.abs(evalAfterMate ?? 1);
    const bestHint = bestMoveSan ? ` Сильнее было ${bestMoveSan}.` : '';
    return `Грубый зевок: ход допускает форсированный мат в ${m}.${bestHint}`;
  }

  if (missedMate) {
    const m = Math.abs(evalBeforeMate ?? 1);
    const bestHint = bestMoveSan ? ` (${bestMoveSan})` : '';
    return `Упущен форсированный мат в ${m}${bestHint}.`;
  }

  if (classification === 'brilliant' && isSacrifice) {
    return `Жертва материала с сохранением перевеса — сильнейшее продолжение в позиции.`;
  }

  if (classification === 'blunder' || classification === 'mistake' || classification === 'inaccuracy') {
    const parts: string[] = [];
    const pawns = (cpLoss / 100).toFixed(1);

    // Inspect hanging own pieces left after this move
    const hangingOwn = findHangingPieces(node.fen).filter(
      (h) => h.color === node.color && h.type !== 'p'
    );
    const undef = hangingOwn.find((h) => h.severity === 'undefended' || h.severity === 'en-prise');

    if (undef) {
      parts.push(
        `Под боем остаётся ${PIECE_NAME_RU[undef.type]} на ${undef.square} (потеря ~${pawns} пешки).`
      );
    } else if (classification === 'blunder') {
      parts.push(`Серьёзный просчёт с потерей около ${pawns} пешки по оценке.`);
    } else if (classification === 'mistake') {
      parts.push(`Заметная ошибка (потеря ~${pawns} пешки).`);
    } else {
      parts.push(`Небольшая неточность (потеря ~${pawns} пешки).`);
    }

    if (bestMoveSan && bestMoveSan !== node.san) {
      // Check if best move captures a piece or gives check
      let extra = '';
      try {
        const before = new Chess(node.fenBefore);
        const mv = before.move(bestMoveSan);
        if (mv?.captured) {
          extra = ` (забирая ${PIECE_NAME_RU_ACC[mv.captured as PieceSymbol]} на ${mv.to})`;
        } else if (before.inCheck()) {
          extra = ' с шахом';
        }
      } catch {
        // ignore
      }
      parts.push(`Сильнее было ${bestMoveSan}${extra}.`);
    }

    return parts.join(' ');
  }

  // Good / Best / Excellent moves
  const motifHints = motifs.filter((m) => m !== 'Фигура оставлена под боем');
  if (motifHints.length > 0) {
    const prefix = classification === 'best' ? 'Лучший ход' : 'Точный ход';
    return `${prefix}: ${motifHints.join(', ').toLowerCase()}.`;
  }

  if (classification === 'best') {
    return 'Сильнейший ход по оценке Stockfish — поддерживает оптимальный план.';
  }
  if (classification === 'excellent') {
    return 'Очень точный ход, практически не уступающий первой линии движка.';
  }
  return 'Надёжный развивающий или профилактический ход.';
}

export function extractSquareLabel(sq: Square): string {
  return sq.toUpperCase();
}
