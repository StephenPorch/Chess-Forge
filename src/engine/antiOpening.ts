import { Chess } from 'chess.js';
import type { Color, EngineLine, PieceSymbol, Square } from '../types/chess';
import type { BookMoveEntry, OpeningLineSummary, OpponentProfile } from '../types/scouting';
import { lookupEcoSync, normalizeFenKey } from '../chess/eco';

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const DEFAULT_MAX_SOUND_CP_LOSS = 60;
export const INACCURACY_MAX_CP_LOSS = 130;

export type AntiBookStatus = 'out_of_book' | 'weak_branch' | 'rare_branch' | 'main_book';

export interface TrimmedOpeningLine {
  movesSan: string[];
  movesUci: string[];
  fenEnd: string;
  trimmed: boolean;
}

export interface OpponentBookReply {
  uci: string;
  san: string;
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
  source: 'guide_book' | 'book' | 'guide';
  count?: number;
  totalCount?: number;
  winRate?: number;
}

export interface AntiOpeningCandidate {
  uci: string;
  san: string;
  from: Square;
  to: Square;
  promotion?: PieceSymbol;
  evalCpWhite?: number;
  evalMateWhite?: number;
  userScoreCp: number;
  cpLoss: number;
  isSound: boolean;
  bookStatus: AntiBookStatus;
  oppGamesCount: number;
  oppWinRate: number | null;
  expectedOppReplySan?: string;
  pvSan: string[];
  antiScore: number;
}

export interface AntiMoveVerdict {
  accepted: boolean;
  severity: 'anti_hit' | 'solid' | 'inaccuracy' | 'blunder' | 'no_engine';
  cpLoss: number;
  evalAfterWhiteCp?: number;
  evalAfterWhiteMate?: number;
  refutationSan?: string;
  refutationUci?: string;
  bookStatus: AntiBookStatus;
  oppGamesCount: number;
  oppWinRate: number | null;
  recommended: AntiOpeningCandidate | null;
  candidates: AntiOpeningCandidate[];
}

export function engineLineScoreForColor(
  line: Pick<EngineLine, 'scoreCp' | 'scoreMate'>,
  color: Color
): number {
  const sign = color === 'w' ? 1 : -1;
  if (line.scoreMate !== undefined && Number.isFinite(line.scoreMate) && line.scoreMate !== 0) {
    const signed = line.scoreMate * sign;
    return signed > 0 ? 10000 - Math.abs(signed) * 10 : -10000 + Math.abs(signed) * 10;
  }
  const cp = line.scoreCp !== undefined && Number.isFinite(line.scoreCp) ? line.scoreCp : 0;
  return cp * sign;
}

/**
 * Trims a stored OpeningLineSummary strictly to its last recognized ECO ply
 * using the loaded ECO dictionary. Safely strips legacy post-ECO raw game moves
 * (including blunders cached in older IndexedDB profiles).
 */
export function trimOpeningLineToEco(line: OpeningLineSummary): TrimmedOpeningLine {
  const chess = new Chess(START_FEN);
  const validSan: string[] = [];
  const validUci: string[] = [];
  const fens: string[] = [];

  let exactCodePly = 0;
  let anyEcoPly = 0;

  for (let i = 0; i < line.movesUci.length; i++) {
    const rawUci = line.movesUci[i];
    if (!rawUci || rawUci.length < 4) break;
    const from = rawUci.slice(0, 2) as Square;
    const to = rawUci.slice(2, 4) as Square;
    const promotion = rawUci[4] as PieceSymbol | undefined;
    let mv = null;
    try {
      mv = chess.move({ from, to, promotion });
    } catch {
      break;
    }
    if (!mv) break;

    const ply = i + 1;
    const fen = chess.fen();
    validSan.push(mv.san);
    validUci.push(`${mv.from}${mv.to}${mv.promotion ?? ''}`);
    fens.push(fen);

    const hit = lookupEcoSync(fen, ply);
    if (hit) {
      anyEcoPly = ply;
      if (hit.code === line.ecoCode) {
        exactCodePly = ply;
      }
    }
  }

  const targetLen = exactCodePly > 0 ? exactCodePly : anyEcoPly > 0 ? anyEcoPly : validUci.length;
  const movesSan = validSan.slice(0, targetLen);
  const movesUci = validUci.slice(0, targetLen);
  const fenEnd = targetLen > 0 ? fens[targetLen - 1] : START_FEN;

  return {
    movesSan,
    movesUci,
    fenEnd,
    trimmed: targetLen < validUci.length,
  };
}

/**
 * Returns opponent's legal book replies in a given position, sorted by frequency descending.
 */
export function getOpponentBookResponses(
  profile: OpponentProfile,
  opponentColor: Color,
  fen: string
): BookMoveEntry[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  const legalMoves = chess.moves({ verbose: true });
  if (legalMoves.length === 0) return [];
  const legalUciSet = new Set(legalMoves.map((m) => `${m.from}${m.to}${m.promotion ?? ''}`));

  const book = opponentColor === 'w' ? profile.openingBookWhite : profile.openingBookBlack;
  const raw = book[normalizeFenKey(fen)] ?? [];

  return raw
    .filter((entry) => entry.count > 0 && legalUciSet.has(entry.uci))
    .slice()
    .sort((a, b) => b.count - a.count || b.winRate - a.winRate);
}

export function inspectOpponentBookAfterMove(
  profile: OpponentProfile,
  opponentColor: Color,
  fenAfterMove: string
): {
  bookStatus: AntiBookStatus;
  oppGamesCount: number;
  oppWinRate: number | null;
  topReply?: BookMoveEntry;
} {
  const responses = getOpponentBookResponses(profile, opponentColor, fenAfterMove);
  const oppGamesCount = responses.reduce((s, r) => s + r.count, 0);
  if (oppGamesCount === 0) {
    return {
      bookStatus: 'out_of_book',
      oppGamesCount: 0,
      oppWinRate: null,
    };
  }
  const weightedWinSum = responses.reduce((s, r) => s + r.winRate * r.count, 0);
  const oppWinRate = Math.round(weightedWinSum / oppGamesCount);

  let bookStatus: AntiBookStatus = 'main_book';
  if (oppWinRate <= 45) {
    bookStatus = 'weak_branch';
  } else if (oppGamesCount <= 2 && oppWinRate < 60) {
    bookStatus = 'rare_branch';
  }

  return {
    bookStatus,
    oppGamesCount,
    oppWinRate,
    topReply: responses[0],
  };
}

export interface PreparedBranchStat {
  userMoveUci: string;
  userMoveSan: string;
  oppGamesCount: number;
  oppWinRate: number;
  topOppReplySan?: string;
}

/**
 * Given a position where it is the USER's turn, inspects which legal user moves
 * lead into positions that exist in the opponent's opening book (and how the
 * opponent scored there). Fast O(legalMoves) hash lookup via undo().
 */
export function getOpponentPreparedBranches(
  profile: OpponentProfile,
  opponentColor: Color,
  fen: string
): PreparedBranchStat[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  if (chess.turn() === opponentColor) return [];

  const book = opponentColor === 'w' ? profile.openingBookWhite : profile.openingBookBlack;
  const legalMoves = chess.moves({ verbose: true });
  const results: PreparedBranchStat[] = [];

  for (const mv of legalMoves) {
    const made = chess.move(mv);
    if (!made) continue;
    const nextFen = chess.fen();
    const raw = book[normalizeFenKey(nextFen)];
    if (raw && raw.length > 0) {
      const valid = getOpponentBookResponses(profile, opponentColor, nextFen);
      const oppGamesCount = valid.reduce((s, r) => s + r.count, 0);
      if (oppGamesCount > 0) {
        const weighted = valid.reduce((s, r) => s + r.winRate * r.count, 0);
        results.push({
          userMoveUci: `${made.from}${made.to}${made.promotion ?? ''}`,
          userMoveSan: made.san,
          oppGamesCount,
          oppWinRate: Math.round(weighted / oppGamesCount),
          topOppReplySan: valid[0]?.san,
        });
      }
    }
    chess.undo();
  }

  return results.sort((a, b) => b.oppGamesCount - a.oppGamesCount || b.oppWinRate - a.oppWinRate);
}

/**
 * Picks opponent's opening move from the selected ECO guide (while on-track)
 * or from the opponent's real opening book. Returns `null` when opponent is out of book.
 */
export function pickOpponentOpeningMove(params: {
  fen: string;
  ply: number;
  profile: OpponentProfile;
  opponentColor: Color;
  guideUci: string[];
  onGuideTrack: boolean;
}): OpponentBookReply | null {
  const { fen, ply, profile, opponentColor, guideUci, onGuideTrack } = params;
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  if (chess.turn() !== opponentColor) return null;

  const bookEntries = getOpponentBookResponses(profile, opponentColor, fen);
  const totalCount = bookEntries.reduce((s, e) => s + e.count, 0);

  if (onGuideTrack && ply < guideUci.length) {
    const gUci = guideUci[ply];
    if (gUci && gUci.length >= 4) {
      const from = gUci.slice(0, 2) as Square;
      const to = gUci.slice(2, 4) as Square;
      const promotion = gUci[4] as PieceSymbol | undefined;
      try {
        const mv = chess.move({ from, to, promotion });
        if (mv) {
          const normalizedUci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
          const bookHit = bookEntries.find((e) => e.uci === normalizedUci);
          return {
            uci: normalizedUci,
            san: mv.san,
            from: mv.from as Square,
            to: mv.to as Square,
            promotion: mv.promotion as PieceSymbol | undefined,
            source: bookHit ? 'guide_book' : 'guide',
            count: bookHit?.count,
            totalCount: bookHit ? totalCount : undefined,
            winRate: bookHit?.winRate,
          };
        }
      } catch {
        // Fall through to book lookup
      }
    }
  }

  if (bookEntries.length > 0) {
    const top = bookEntries[0];
    return {
      uci: top.uci,
      san: top.san,
      from: top.uci.slice(0, 2) as Square,
      to: top.uci.slice(2, 4) as Square,
      promotion: top.uci[4] as PieceSymbol | undefined,
      source: 'book',
      count: top.count,
      totalCount,
      winRate: top.winRate,
    };
  }

  return null;
}

/**
 * Ranks Stockfish MultiPV candidates for the user, strictly prioritizing
 * engine-sound moves (cpLoss <= maxSoundCpLoss) that take the opponent out of book
 * or steer into low-winrate branches.
 */
export function rankAntiOpeningCandidates(params: {
  fen: string;
  userColor: Color;
  profile: OpponentProfile;
  engineLines: EngineLine[];
  maxSoundCpLoss?: number;
}): AntiOpeningCandidate[] {
  const { fen, userColor, profile, engineLines, maxSoundCpLoss = DEFAULT_MAX_SOUND_CP_LOSS } = params;
  const opponentColor: Color = userColor === 'w' ? 'b' : 'w';

  let baseChess: Chess;
  try {
    baseChess = new Chess(fen);
  } catch {
    return [];
  }
  if (baseChess.turn() !== userColor) return [];

  const deduped = new Map<
    string,
    {
      uci: string;
      san: string;
      from: Square;
      to: Square;
      promotion?: PieceSymbol;
      line: EngineLine;
      userScoreCp: number;
      nextFen: string;
    }
  >();

  for (const line of engineLines) {
    const rawUci = line.pvUci[0];
    if (!rawUci || rawUci.length < 4) continue;
    const from = rawUci.slice(0, 2) as Square;
    const to = rawUci.slice(2, 4) as Square;
    const promotion = rawUci[4] as PieceSymbol | undefined;

    const c = new Chess(fen);
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      continue;
    }
    if (!mv) continue;

    const uci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
    const userScoreCp = engineLineScoreForColor(line, userColor);
    const existing = deduped.get(uci);
    if (!existing || userScoreCp > existing.userScoreCp) {
      deduped.set(uci, {
        uci,
        san: mv.san,
        from: mv.from as Square,
        to: mv.to as Square,
        promotion: mv.promotion as PieceSymbol | undefined,
        line,
        userScoreCp,
        nextFen: c.fen(),
      });
    }
  }

  if (deduped.size === 0) return [];

  const bestUserScoreCp = Math.max(...[...deduped.values()].map((d) => d.userScoreCp));

  const ranked: AntiOpeningCandidate[] = [...deduped.values()].map((item) => {
    const cpLoss = Math.max(0, Math.round(bestUserScoreCp - item.userScoreCp));
    const walksIntoMate =
      item.line.scoreMate !== undefined &&
      item.line.scoreMate !== 0 &&
      item.line.scoreMate * (userColor === 'w' ? 1 : -1) < 0;
    const isSound = !walksIntoMate && cpLoss <= maxSoundCpLoss;

    const bookInfo = inspectOpponentBookAfterMove(profile, opponentColor, item.nextFen);

    let antiScore: number;
    if (!isSound) {
      antiScore = -1000 - cpLoss;
    } else {
      let bonus = 0;
      if (bookInfo.bookStatus === 'weak_branch') {
        bonus = 55 + Math.min(20, Math.max(0, 45 - (bookInfo.oppWinRate ?? 45)));
      } else if (bookInfo.bookStatus === 'out_of_book') {
        bonus = 42;
      } else if (bookInfo.bookStatus === 'rare_branch') {
        bonus = 20;
      }
      antiScore = bonus - cpLoss;
    }

    return {
      uci: item.uci,
      san: item.san,
      from: item.from,
      to: item.to,
      promotion: item.promotion,
      evalCpWhite: item.line.scoreCp,
      evalMateWhite: item.line.scoreMate,
      userScoreCp: item.userScoreCp,
      cpLoss,
      isSound,
      bookStatus: bookInfo.bookStatus,
      oppGamesCount: bookInfo.oppGamesCount,
      oppWinRate: bookInfo.oppWinRate,
      expectedOppReplySan: bookInfo.topReply?.san ?? item.line.pvSan[1],
      pvSan: item.line.pvSan,
      antiScore,
    };
  });

  ranked.sort((a, b) => b.antiScore - a.antiScore || a.cpLoss - b.cpLoss);
  return ranked;
}

/**
 * Evaluates a user's played move against Stockfish MultiPV pre-analysis (and optional
 * post-move eval if the move wasn't in the top MultiPV lines) plus opponent's book.
 */
export function evaluateUserAntiMove(params: {
  fenBefore: string;
  fenAfter: string;
  moveUci: string;
  userColor: Color;
  profile: OpponentProfile;
  precomputedLines: EngineLine[];
  afterMoveEval?: EngineLine | null;
  maxSoundCpLoss?: number;
}): AntiMoveVerdict {
  const {
    fenBefore,
    fenAfter,
    moveUci,
    userColor,
    profile,
    precomputedLines,
    afterMoveEval,
    maxSoundCpLoss = DEFAULT_MAX_SOUND_CP_LOSS,
  } = params;
  const opponentColor: Color = userColor === 'w' ? 'b' : 'w';

  const candidates = rankAntiOpeningCandidates({
    fen: fenBefore,
    userColor,
    profile,
    engineLines: precomputedLines,
    maxSoundCpLoss,
  });
  const recommended = candidates.find((c) => c.isSound) ?? candidates[0] ?? null;
  const bookInfo = inspectOpponentBookAfterMove(profile, opponentColor, fenAfter);

  // Check if user's move was the sole legal move -> always accepted
  let onlyMove = false;
  try {
    const c = new Chess(fenBefore);
    onlyMove = c.moves().length <= 1;
  } catch {
    onlyMove = false;
  }

  if (onlyMove) {
    return {
      accepted: true,
      severity: 'solid',
      cpLoss: 0,
      evalAfterWhiteCp: afterMoveEval?.scoreCp,
      evalAfterWhiteMate: afterMoveEval?.scoreMate,
      bookStatus: bookInfo.bookStatus,
      oppGamesCount: bookInfo.oppGamesCount,
      oppWinRate: bookInfo.oppWinRate,
      recommended,
      candidates,
    };
  }

  if (candidates.length === 0) {
    return {
      accepted: true,
      severity: 'no_engine',
      cpLoss: 0,
      evalAfterWhiteCp: afterMoveEval?.scoreCp,
      evalAfterWhiteMate: afterMoveEval?.scoreMate,
      bookStatus: bookInfo.bookStatus,
      oppGamesCount: bookInfo.oppGamesCount,
      oppWinRate: bookInfo.oppWinRate,
      recommended: null,
      candidates: [],
    };
  }

  const bestUserScoreCp = Math.max(...candidates.map((c) => c.userScoreCp));
  const matchedCandidate = candidates.find((c) => c.uci === moveUci);

  let cpLoss: number;
  let evalAfterWhiteCp: number | undefined;
  let evalAfterWhiteMate: number | undefined;
  let refutationSan: string | undefined;
  let refutationUci: string | undefined;
  let walksIntoMate = false;

  if (matchedCandidate) {
    cpLoss = matchedCandidate.cpLoss;
    evalAfterWhiteCp = matchedCandidate.evalCpWhite;
    evalAfterWhiteMate = matchedCandidate.evalMateWhite;
    refutationSan = matchedCandidate.pvSan[1];
    walksIntoMate = !matchedCandidate.isSound && matchedCandidate.cpLoss <= maxSoundCpLoss;
  } else if (afterMoveEval) {
    const playedScore = engineLineScoreForColor(afterMoveEval, userColor);
    cpLoss = Math.max(0, Math.round(bestUserScoreCp - playedScore));
    evalAfterWhiteCp = afterMoveEval.scoreCp;
    evalAfterWhiteMate = afterMoveEval.scoreMate;
    refutationSan = afterMoveEval.pvSan[0];
    refutationUci = afterMoveEval.pvUci[0];
    walksIntoMate =
      afterMoveEval.scoreMate !== undefined &&
      afterMoveEval.scoreMate !== 0 &&
      afterMoveEval.scoreMate * (userColor === 'w' ? 1 : -1) < 0;
  } else {
    return {
      accepted: true,
      severity: 'no_engine',
      cpLoss: 0,
      bookStatus: bookInfo.bookStatus,
      oppGamesCount: bookInfo.oppGamesCount,
      oppWinRate: bookInfo.oppWinRate,
      recommended,
      candidates,
    };
  }

  const accepted = !walksIntoMate && cpLoss <= maxSoundCpLoss;
  let severity: AntiMoveVerdict['severity'];
  if (accepted) {
    severity =
      bookInfo.bookStatus === 'out_of_book' || bookInfo.bookStatus === 'weak_branch'
        ? 'anti_hit'
        : 'solid';
  } else if (!walksIntoMate && cpLoss <= INACCURACY_MAX_CP_LOSS) {
    severity = 'inaccuracy';
  } else {
    severity = 'blunder';
  }

  return {
    accepted,
    severity,
    cpLoss,
    evalAfterWhiteCp,
    evalAfterWhiteMate,
    refutationSan,
    refutationUci,
    bookStatus: bookInfo.bookStatus,
    oppGamesCount: bookInfo.oppGamesCount,
    oppWinRate: bookInfo.oppWinRate,
    recommended,
    candidates,
  };
}
