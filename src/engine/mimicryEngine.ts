import { Chess } from 'chess.js';
import type { Color, PieceSymbol, Square } from '../types/chess';
import type {
  BookMoveEntry,
  MimicryCandidate,
  MimicryMoveDecision,
  OpponentProfile,
  StyleDna,
} from '../types/scouting';
import { computeMaterialBalance, findHangingPieces, PIECE_VALUE } from '../chess/boardAnalysis';
import { normalizeFenKey } from '../chess/eco';
import { stockfish } from './stockfishClient';

const CENTER_SQ = new Set(['d4', 'd5', 'e4', 'e5', 'c4', 'c5', 'f4', 'f5']);

export interface MimicryOptions {
  bookStrictness?: number; // 0..1 (higher = strictly favors top-frequency book lines)
  eloOverride?: number; // optional Elo target 800..2500
  deterministic?: boolean; // true in unit tests for reproducible selection
}

interface MoveFeatures {
  aggression: number;
  trades: number;
  risk: number;
  positional: number;
  dominantTag: 'aggression' | 'trades' | 'risk' | 'positional';
}

function squareToRC(sq: Square): { r: number; c: number } {
  return { r: 8 - parseInt(sq[1], 10), c: sq.charCodeAt(0) - 97 };
}

function findEnemyKing(chess: Chess, enemy: Color): Square | null {
  const b = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = b[r][c];
      if (p && p.color === enemy && p.type === 'k') {
        return `${String.fromCharCode(97 + c)}${8 - r}` as Square;
      }
    }
  }
  return null;
}

export function extractCandidateFeatures(fen: string, uci: string): MoveFeatures {
  if (!uci || uci.length < 4) {
    return { aggression: 0, trades: 0, risk: 0, positional: 0, dominantTag: 'positional' };
  }
  const from = uci.slice(0, 2) as Square;
  const to = uci.slice(2, 4) as Square;
  const promotion = uci.length > 4 ? (uci[4] as PieceSymbol) : undefined;

  let before: Chess;
  let after: Chess;
  try {
    before = new Chess(fen);
    after = new Chess(fen);
  } catch {
    return { aggression: 0, trades: 0, risk: 0, positional: 0, dominantTag: 'positional' };
  }
  const mover = before.turn() as Color;
  const enemy: Color = mover === 'w' ? 'b' : 'w';
  const moving = before.get(from);
  const captured = before.get(to);

  let moved = null;
  try {
    moved = after.move({ from, to, promotion });
  } catch {
    return { aggression: 0, trades: 0, risk: 0, positional: 0, dominantTag: 'positional' };
  }
  if (!moved) {
    return { aggression: 0, trades: 0, risk: 0, positional: 0, dominantTag: 'positional' };
  }

  let aggression = 0;
  let trades = 0;
  let risk = 0;
  let positional = 0;

  const toRC = squareToRC(to);
  const fromRC = squareToRC(from);

  // Checks & enemy king pressure
  if (after.isCheckmate()) {
    aggression += 2.0;
  } else if (after.inCheck()) {
    aggression += 1.05;
    risk += 0.35;
  }

  const enemyKingSq = findEnemyKing(after, enemy);
  if (enemyKingSq) {
    const kRC = squareToRC(enemyKingSq);
    const distAfter = Math.max(Math.abs(toRC.r - kRC.r), Math.abs(toRC.c - kRC.c));
    const distBefore = Math.max(Math.abs(fromRC.r - kRC.r), Math.abs(fromRC.c - kRC.c));
    if (distAfter <= 2 && distAfter < distBefore) {
      aggression += 0.75;
    }
    // Pawn storm near enemy king
    if (
      moving?.type === 'p' &&
      Math.abs(toRC.c - kRC.c) <= 2 &&
      ((mover === 'w' && toRC.r <= 4) || (mover === 'b' && toRC.r >= 3))
    ) {
      aggression += 0.7;
      risk += 0.45;
    }
  }

  // Advancing into enemy territory
  if (moving && moving.type !== 'p' && moving.type !== 'k') {
    const intoEnemy = mover === 'w' ? toRC.r <= 3 && fromRC.r >= 4 : toRC.r >= 4 && fromRC.r <= 3;
    if (intoEnemy) aggression += 0.45;
  }

  // Captures & trades
  if (captured && moving) {
    const mvVal = PIECE_VALUE[moving.type as PieceSymbol];
    const capVal = PIECE_VALUE[captured.type as PieceSymbol];
    if (moving.type === 'q' && captured.type === 'q') {
      trades += 1.35;
      aggression -= 0.4;
      risk -= 0.45;
    } else if (Math.abs(mvVal - capVal) <= 0.5) {
      trades += 0.9;
      positional += 0.15;
    } else if (capVal > mvVal) {
      aggression += 0.4;
      trades += 0.35;
    } else {
      // Piece capturing lower-value piece -> potential sacrifice!
      risk += 0.95;
      aggression += 0.5;
    }
  } else {
    trades -= 0.25;
  }

  // Check if moving piece enters an attacked square as a tactical sacrifice / sharp thrust
  if (moving && moving.type !== 'p' && moving.type !== 'k') {
    const hanging = findHangingPieces(after.fen());
    const movedIsHanging = hanging.some(
      (h) => h.square === to && h.color === mover && (h.severity === 'undefended' || h.severity === 'en-prise')
    );
    if (movedIsHanging) {
      risk += 1.1;
      aggression += 0.55;
      positional -= 0.4;
    } else if (hanging.every((h) => h.color !== mover)) {
      positional += 0.35;
    }
  }

  // Positional signals: castling, center occupation, development, prophylaxis
  if (moved.san.startsWith('O-O')) {
    positional += 0.95;
    risk -= 0.3;
  }
  if (CENTER_SQ.has(to)) {
    positional += 0.55;
  }
  if (
    moving &&
    (moving.type === 'n' || moving.type === 'b') &&
    ((mover === 'w' && fromRC.r === 7 && toRC.r <= 5) ||
      (mover === 'b' && fromRC.r === 0 && toRC.r >= 2))
  ) {
    positional += 0.5;
  }
  if (moving?.type === 'p' && !captured && (to === 'h3' || to === 'a3' || to === 'h6' || to === 'a6' || to === 'g3' || to === 'g6')) {
    positional += 0.5;
    risk -= 0.25;
  }

  const pairs: Array<[MoveFeatures['dominantTag'], number]> = [
    ['aggression', aggression],
    ['trades', trades],
    ['risk', risk],
    ['positional', positional],
  ];
  pairs.sort((a, b) => b[1] - a[1]);

  return {
    aggression,
    trades,
    risk,
    positional,
    dominantTag: pairs[0][0],
  };
}

function scoreCpFromMover(cand: MimicryCandidate, mover: Color): number {
  const sign = mover === 'w' ? 1 : -1;
  if (cand.scoreMate !== undefined && Number.isFinite(cand.scoreMate) && cand.scoreMate !== 0) {
    return cand.scoreMate * sign > 0 ? 10000 - Math.abs(cand.scoreMate) * 10 : -10000 + Math.abs(cand.scoreMate) * 10;
  }
  const cp = cand.scoreCp !== undefined && Number.isFinite(cand.scoreCp) ? cand.scoreCp : 0;
  return cp * sign;
}

function eloToMaxCpTolerance(elo: number): { maxCpDrop: number; noiseTemp: number; blunderProb: number } {
  const safeElo = Number.isFinite(elo) ? elo : 1500;
  const clamped = Math.max(800, Math.min(2700, safeElo));
  if (clamped >= 2300) return { maxCpDrop: 40, noiseTemp: 14, blunderProb: 0.0 };
  if (clamped >= 1900) return { maxCpDrop: 75, noiseTemp: 24, blunderProb: 0.02 };
  if (clamped >= 1500) return { maxCpDrop: 130, noiseTemp: 38, blunderProb: 0.05 };
  if (clamped >= 1200) return { maxCpDrop: 210, noiseTemp: 55, blunderProb: 0.09 };
  return { maxCpDrop: 310, noiseTemp: 80, blunderProb: 0.14 };
}

function pickWeighted<T>(items: Array<{ item: T; weight: number }>, deterministic: boolean): T {
  if (deterministic || items.length === 1) {
    return items.slice().sort((a, b) => b.weight - a.weight)[0].item;
  }
  const total = items.reduce((s, x) => s + Math.max(0.0001, x.weight), 0);
  let r = Math.random() * total;
  for (const x of items) {
    r -= Math.max(0.0001, x.weight);
    if (r <= 0) return x.item;
  }
  return items[0].item;
}

function buildCoachTip(profile: OpponentProfile, phase: 'opening' | 'middlegame' | 'endgame'): string {
  if (phase === 'endgame' && profile.styleDna.endgameStability < 60) {
    return `У ${profile.name} проседает точность в эндшпиле — активизируйте короля и давите по слабым пешкам.`;
  }
  if (profile.gameplanTips.length > 0) {
    return profile.gameplanTips[0];
  }
  if (profile.styleDna.aggression >= 70) {
    return `Ожидайте тактических угроз от ${profile.name} — контролируйте центр и не задерживайте рокировку.`;
  }
  if (profile.styleDna.trades >= 64) {
    return `${profile.name} любит упрощения — сохраняйте фигуры и напряжение, если хотите играть на победу.`;
  }
  return `Следите за профилактикой и ключевыми полями — ${profile.name} наказывает структурные слабости.`;
}

function explainStyleChoice(
  dna: StyleDna,
  feat: MoveFeatures,
  profileName: string
): { title: string; detail: string } {
  const contribs: Array<{ key: MoveFeatures['dominantTag']; score: number }> = [
    { key: 'aggression', score: ((dna.aggression - 50) / 50) * feat.aggression },
    { key: 'trades', score: ((dna.trades - 50) / 50) * feat.trades },
    { key: 'risk', score: ((dna.tacticalRisk - 50) / 50) * feat.risk },
    { key: 'positional', score: ((dna.positional - 50) / 50) * feat.positional },
  ];
  contribs.sort((a, b) => b.score - a.score);
  const top = contribs[0];

  if (top.score > 0.12) {
    switch (top.key) {
      case 'aggression':
        return {
          title: `Стиль: Агрессия (${dna.aggression})`,
          detail: `${profileName} выбирает активный ход с давлением на позицию и зону вашего короля.`,
        };
      case 'trades':
        return {
          title: `Стиль: Размены (${dna.trades})`,
          detail: `${profileName} стремится к упрощению структуры и размену активных фигур.`,
        };
      case 'risk':
        return {
          title: `Стиль: Тактический риск (${dna.tacticalRisk})`,
          detail: `${profileName} обостряет борьбу и идёт на счётную позицию с высоким напряжением.`,
        };
      case 'positional':
        return {
          title: `Стиль: Позиционность (${dna.positional})`,
          detail: `${profileName} укрепляет центр, структуру и профилактику вместо резких выпадов.`,
        };
    }
  }

  return {
    title: 'Сильнейший практический ход',
    detail: `${profileName} выбирает объективно надёжное продолжение по оценке позиции.`,
  };
}

/**
 * Pure deterministic/probabilistic move selector over Stockfish MultiPV candidates
 * guided by an OpponentProfile's opening book, Style DNA, and phase accuracy.
 * Exported cleanly for unit testing without Worker I/O.
 */
export function selectMimicryMoveFromCandidates(
  fen: string,
  candidates: MimicryCandidate[],
  profile: OpponentProfile,
  opts: MimicryOptions = {}
): MimicryMoveDecision {
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true });
  if (legalMoves.length === 0) {
    throw new Error('В позиции нет легальных ходов (партия завершена).');
  }
  const legalUciSet = new Set(legalMoves.map((m) => `${m.from}${m.to}${m.promotion ?? ''}`));

  const mover = chess.turn() as Color;
  const fullMove = parseInt(fen.split(' ')[5] || '1', 10);
  const ply = Math.max(0, ((Number.isFinite(fullMove) ? fullMove : 1) - 1) * 2 + (mover === 'b' ? 1 : 0));
  const mat = computeMaterialBalance(fen);
  const phase: 'opening' | 'middlegame' | 'endgame' =
    ply <= 16 ? 'opening' : mat.white <= 13 && mat.black <= 13 ? 'endgame' : 'middlegame';

  const rawStrictness = opts.bookStrictness ?? 0.75;
  const bookStrictness = Number.isFinite(rawStrictness) ? Math.max(0, Math.min(1, rawStrictness)) : 0.75;
  const deterministic = opts.deterministic ?? false;

  // 1. Check opponent's real frequency-weighted opening book
  const book = mover === 'w' ? profile.openingBookWhite : profile.openingBookBlack;
  const bookEntries: BookMoveEntry[] | undefined = book[normalizeFenKey(fen)];
  if (bookEntries && bookEntries.length > 0) {
    const totalCount = bookEntries.reduce((s, e) => s + Math.max(0, e.count), 0);
    // Validate legality before sampling
    const legalEntries = bookEntries.filter((e) => e.count > 0 && legalUciSet.has(e.uci));

    if (legalEntries.length > 0) {
      const power = 0.7 + bookStrictness * 1.5;
      const picked = pickWeighted(
        legalEntries.map((e) => ({ item: e, weight: Math.pow(e.count, power) })),
        deterministic
      );
      const pct = Math.round((picked.count / Math.max(1, totalCount)) * 100);
      return {
        uci: picked.uci,
        san: picked.san,
        from: picked.uci.slice(0, 2) as Square,
        to: picked.uci.slice(2, 4) as Square,
        promotion: picked.uci[4] as PieceSymbol | undefined,
        reasonKind: 'book',
        reasonTitle: `Дебютная книга (${pct}%)`,
        reasonDetail: `${profile.name} играл ${picked.san} в ${picked.count} из ${totalCount} партий этой позиции (результат ${picked.winRate}%).`,
        coachTip: buildCoachTip(profile, phase),
        bookFrequencyPct: pct,
      };
    }
  }

  // 2. Style-DNA Weighted MultiPV Selection (filter to legal moves and sort best-first)
  const validCandidates = candidates
    .filter((c) => legalUciSet.has(c.uci))
    .slice()
    .sort((a, b) => scoreCpFromMover(b, mover) - scoreCpFromMover(a, mover));

  if (validCandidates.length === 0) {
    const fallback = legalMoves[0];
    return {
      uci: `${fallback.from}${fallback.to}${fallback.promotion ?? ''}`,
      san: fallback.san,
      from: fallback.from as Square,
      to: fallback.to as Square,
      promotion: fallback.promotion as PieceSymbol | undefined,
      reasonKind: 'tactical',
      reasonTitle: 'Единственный ход',
      reasonDetail: 'Форсированное продолжение.',
      coachTip: buildCoachTip(profile, phase),
    };
  }

  const rawTargetElo = opts.eloOverride ?? profile.estimatedElo;
  const targetElo = Number.isFinite(rawTargetElo) ? rawTargetElo : 1500;
  const { maxCpDrop: baseMaxDrop, noiseTemp } = eloToMaxCpTolerance(targetElo);

  // Expand tolerance if opponent has documented phase weakness
  const phaseMetric = profile.phaseStats[phase];
  const phaseExtraDrop =
    profile.phaseStats.hasEngineData && phaseMetric.avgCpLoss
      ? Math.max(0, phaseMetric.avgCpLoss - 30) * 1.2
      : phase === 'endgame' && profile.styleDna.endgameStability < 55
        ? 45
        : 0;
  const maxCpDrop = baseMaxDrop + phaseExtraDrop;

  const bestScore = scoreCpFromMover(validCandidates[0], mover);

  // Protect against missing immediate mate-in-1 / forced mate when Elo >= 1300
  const forcedWinningMate =
    validCandidates[0].scoreMate !== undefined &&
    validCandidates[0].scoreMate * (mover === 'w' ? 1 : -1) > 0 &&
    Math.abs(validCandidates[0].scoreMate) <= 2 &&
    targetElo >= 1300;

  if (forcedWinningMate) {
    const top = validCandidates[0];
    return {
      uci: top.uci,
      san: top.san,
      from: top.uci.slice(0, 2) as Square,
      to: top.uci.slice(2, 4) as Square,
      promotion: top.uci[4] as PieceSymbol | undefined,
      reasonKind: 'tactical',
      reasonTitle: 'Форсированный мат',
      reasonDetail: `${profile.name} реализует форсированный матовый финал.`,
      coachTip: buildCoachTip(profile, phase),
    };
  }

  const dna = profile.styleDna;
  const wAgg = (dna.aggression - 50) / 50; // -1..+1
  const wTrd = (dna.trades - 50) / 50;
  const wRsk = (dna.tacticalRisk - 50) / 50;
  const wPos = (dna.positional - 50) / 50;

  const scored = validCandidates
    .map((cand) => {
      const sc = scoreCpFromMover(cand, mover);
      const cpDrop = Math.max(0, bestScore - sc);
      const feat = extractCandidateFeatures(fen, cand.uci);

      // Style alignment dot product
      const styleDot =
        wAgg * feat.aggression +
        wTrd * feat.trades +
        wRsk * feat.risk +
        wPos * feat.positional;

      // Utility balances engine accuracy and style alignment (1.0 styleDot ≈ 60 cp bonus)
      const accuracyWeight = targetElo >= 2200 ? 1.15 : targetElo >= 1600 ? 0.85 : 0.6;
      const utility = styleDot * 65 - cpDrop * accuracyWeight;

      return { cand, cpDrop, feat, styleDot, utility };
    })
    .filter((x, idx) => idx === 0 || x.cpDrop <= maxCpDrop + Math.max(0, x.styleDot * 45));

  const maxUtil = Math.max(...scored.map((s) => s.utility));
  const temp = Math.max(12, noiseTemp);
  const picked = pickWeighted(
    scored.map((s) => ({
      item: s,
      weight: Math.exp((s.utility - maxUtil) / temp),
    })),
    deterministic
  );

  const isPhaseSlip = picked.cpDrop >= 95 && phaseExtraDrop >= 25;
  const styleExp = explainStyleChoice(dna, picked.feat, profile.name);

  return {
    uci: picked.cand.uci,
    san: picked.cand.san,
    from: picked.cand.uci.slice(0, 2) as Square,
    to: picked.cand.uci.slice(2, 4) as Square,
    promotion: picked.cand.uci[4] as PieceSymbol | undefined,
    reasonKind: isPhaseSlip ? 'phase_error' : 'style',
    reasonTitle: isPhaseSlip
      ? `Характерная неточность (${phase === 'endgame' ? 'эндшпиль' : 'миттельшпиль'})`
      : styleExp.title,
    reasonDetail: isPhaseSlip
      ? `В этой фазе у ${profile.name} падает точность — есть шанс перехватить инициативу.`
      : styleExp.detail,
    coachTip: buildCoachTip(profile, phase),
  };
}

/**
 * Full async move generator using Stockfish 19 WASM MultiPV.
 * Supports both Mimicry mode (with OpponentProfile) and Standard Elo AI (800..2200).
 */
export async function computeBotMove(
  fen: string,
  opts: {
    profile?: OpponentProfile | null;
    standardElo?: number;
    bookStrictness?: number;
    eloOverride?: number;
    signal?: AbortSignal;
  }
): Promise<MimicryMoveDecision> {
  if (opts.signal?.aborted) {
    throw new DOMException('Bot move aborted', 'AbortError');
  }
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true });
  if (legalMoves.length === 0) {
    throw new Error('В позиции нет легальных ходов (партия завершена).');
  }
  const mover = chess.turn() as Color;

  // Fast book shortcut before waking Stockfish!
  if (opts.profile) {
    const book = mover === 'w' ? opts.profile.openingBookWhite : opts.profile.openingBookBlack;
    const hit = book[normalizeFenKey(fen)];
    if (hit && hit.length > 0) {
      const legalUciSet = new Set(legalMoves.map((m) => `${m.from}${m.to}${m.promotion ?? ''}`));
      if (hit.some((e) => e.count > 0 && legalUciSet.has(e.uci))) {
        return selectMimicryMoveFromCandidates(fen, [], opts.profile, {
          bookStrictness: opts.bookStrictness,
          eloOverride: opts.eloOverride,
        });
      }
    }
  }

  const rawElo = opts.profile ? (opts.eloOverride ?? opts.profile.estimatedElo) : (opts.standardElo ?? 1400);
  const targetElo = Number.isFinite(rawElo) ? rawElo : 1400;
  const depth = targetElo >= 2100 ? 13 : targetElo >= 1600 ? 11 : targetElo >= 1200 ? 9 : 7;
  const multiPv = opts.profile ? 7 : 5;

  const evalRes = await stockfish.analyzePosition(fen, {
    depth,
    multiPv,
    signal: opts.signal,
  });

  if (opts.signal?.aborted) {
    throw new DOMException('Bot move aborted', 'AbortError');
  }

  const legalUciSet = new Set(legalMoves.map((m) => `${m.from}${m.to}${m.promotion ?? ''}`));
  const candidates: MimicryCandidate[] = evalRes.lines
    .filter((l) => l.pvUci.length > 0 && l.pvSan.length > 0 && legalUciSet.has(l.pvUci[0]))
    .map((l) => ({
      uci: l.pvUci[0],
      san: l.pvSan[0],
      scoreCp: l.scoreCp,
      scoreMate: l.scoreMate,
      pvSan: l.pvSan,
    }))
    .sort((a, b) => scoreCpFromMover(b, mover) - scoreCpFromMover(a, mover));

  if (opts.profile) {
    return selectMimicryMoveFromCandidates(fen, candidates, opts.profile, {
      bookStrictness: opts.bookStrictness,
      eloOverride: opts.eloOverride,
    });
  }

  // Standard Elo AI selection
  const { maxCpDrop, noiseTemp } = eloToMaxCpTolerance(targetElo);
  if (candidates.length === 0) {
    const fallback = legalMoves[0];
    return {
      uci: `${fallback.from}${fallback.to}${fallback.promotion ?? ''}`,
      san: fallback.san,
      from: fallback.from as Square,
      to: fallback.to as Square,
      promotion: fallback.promotion as PieceSymbol | undefined,
      reasonKind: 'standard_ai',
      reasonTitle: `ИИ ${targetElo} Elo`,
      reasonDetail: 'Форсированный ответ.',
      coachTip: 'Ищите тактические мотивы и контролируйте центр.',
    };
  }

  const bestScore = scoreCpFromMover(candidates[0], mover);
  const eligible = candidates
    .map((c) => ({ c, drop: Math.max(0, bestScore - scoreCpFromMover(c, mover)) }))
    .filter((x, idx) => idx === 0 || x.drop <= maxCpDrop);

  const picked = pickWeighted(
    eligible.map((x) => ({
      item: x,
      weight: Math.exp(-x.drop / Math.max(15, noiseTemp)),
    })),
    false
  );

  return {
    uci: picked.c.uci,
    san: picked.c.san,
    from: picked.c.uci.slice(0, 2) as Square,
    to: picked.c.uci.slice(2, 4) as Square,
    promotion: picked.c.uci[4] as PieceSymbol | undefined,
    reasonKind: 'standard_ai',
    reasonTitle: `Stockfish (~${targetElo} Elo)`,
    reasonDetail:
      picked.drop <= 20
        ? 'Сыграна первая линия движка.'
        : `Выбран человеческий ход с отклонением ${(picked.drop / 100).toFixed(1)} пешки под заданный рейтинг.`,
    coachTip:
      picked.drop >= 80
        ? 'ИИ допустил неточность — поищите тактическое наказание!'
        : 'ИИ играет аккуратно: держите структуру и проверяйте угрозы.',
  };
}
