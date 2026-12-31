import { Chess } from 'chess.js';
import type { Color, GameRecord, MoveNode, PieceSymbol, Square } from '../types/chess';
import type {
  BookMoveEntry,
  ColorRecordStats,
  ExternalAccountBinding,
  OpeningLineSummary,
  OpponentProfile,
  OpponentPuzzle,
  PhaseMetric,
  StyleDna,
  TraitBullet,
} from '../types/scouting';
import {
  computeMaterialBalance,
  findHangingPieces,
  PIECE_VALUE,
} from '../chess/boardAnalysis';
import { lookupEcoSync, normalizeFenKey } from '../chess/eco';
import { analyzeFullGame } from './gameAnalyzer';

const CENTER_SQUARES = new Set(['d4', 'd5', 'e4', 'e5', 'c4', 'c5', 'f4', 'f5']);
const CORE_CENTER = new Set(['d4', 'd5', 'e4', 'e5']);
const START_FEN_KEY = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -';

function clamp(v: number, min = 0, max = 100): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, Math.round(v)));
}

function squareToRC(sq: Square): { r: number; c: number } {
  return { r: 8 - parseInt(sq[1], 10), c: sq.charCodeAt(0) - 97 };
}

function findKingSquare(chess: Chess, color: Color): Square | null {
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const p = board[r][c];
      if (p && p.type === 'k' && p.color === color) {
        return `${String.fromCharCode(97 + c)}${8 - r}` as Square;
      }
    }
  }
  return null;
}

function getGamePhase(fen: string, ply: number): 'opening' | 'middlegame' | 'endgame' {
  if (ply <= 16) return 'opening';
  const mat = computeMaterialBalance(fen);
  // Endgame when both sides have <= 13 non-king points (e.g. R+B+pawns or Q+pawns)
  if (mat.white <= 13 && mat.black <= 13) return 'endgame';
  return 'middlegame';
}

function gameResultScoreForColor(result: string, color: Color): number | null {
  if (result === '1-0') return color === 'w' ? 1 : 0;
  if (result === '0-1') return color === 'b' ? 1 : 0;
  if (result === '1/2-1/2') return 0.5;
  return null;
}

export function matchPlayerName(headerName: string, query: string): boolean {
  const h = headerName.trim().toLowerCase();
  const q = query.trim().toLowerCase();
  if (!q || !h || h === '?' || q === '?') return false;
  if (h === q) return true;
  // Support matching surname e.g. "Tal" matching "Tal, Mikhail" or "Mikhail Tal"
  if (q.length >= 3 && h.includes(q)) return true;
  const hParts = h.split(/[\s,]+/).filter(Boolean);
  const qParts = q.split(/[\s,]+/).filter((w) => w.length >= 3);
  if (h.length >= 3 && qParts.length > 0 && hParts.every((p) => qParts.includes(p))) return true;
  if (qParts.length > 0 && qParts.every((p) => h.includes(p))) return true;
  return false;
}

/**
 * Extracts all unique player names with game counts from a game library,
 * so the user can pick any opponent with 1 click.
 */
export function extractPlayerCandidates(
  games: GameRecord[]
): Array<{ name: string; total: number; asWhite: number; asBlack: number }> {
  const map = new Map<string, { name: string; total: number; asWhite: number; asBlack: number }>();
  const touch = (raw: string, side: Color) => {
    const clean = raw.trim();
    if (!clean || clean === '?' || clean === 'Белые' || clean === 'Чёрные') return;
    const key = clean.toLowerCase();
    const cur = map.get(key) ?? { name: clean, total: 0, asWhite: 0, asBlack: 0 };
    cur.total++;
    if (side === 'w') cur.asWhite++;
    else cur.asBlack++;
    map.set(key, cur);
  };
  for (const g of games) {
    touch(g.white, 'w');
    touch(g.black, 'b');
  }
  return [...map.values()].sort((a, b) => b.total - a.total);
}

function createEmptyPhase(): PhaseMetric {
  return { moveCount: 0, blunders: 0, mistakes: 0, inaccuracies: 0 };
}

function finalizePhase(
  m: PhaseMetric,
  cpLosses: number[],
  accuracies: number[]
): PhaseMetric {
  const avg = (arr: number[]) =>
    arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : undefined;
  return {
    ...m,
    avgCpLoss: avg(cpLosses),
    accuracy: avg(accuracies),
  };
}

function makeColorStats(wins: number, draws: number, losses: number): ColorRecordStats {
  const games = wins + draws + losses;
  const winRate = games > 0 ? Math.round(((wins + draws * 0.5) / games) * 100) : 0;
  return { games, wins, draws, losses, winRate };
}

function classifyArchetype(dna: StyleDna): { archetype: string; summary: string } {
  if (dna.aggression >= 72 && dna.tacticalRisk >= 66) {
    return {
      archetype: 'Комбинационный штурмовик',
      summary:
        'Ищет острые тактические осложнения, жертвы и прямую атаку на короля; опасен при сохранении фигур на доске.',
    };
  }
  if (dna.trades >= 64 && dna.endgameStability >= 66 && dna.tacticalRisk <= 56) {
    return {
      archetype: 'Эндшпильный технарь',
      summary:
        'Стремится к ясной структуре, охотно упрощает позицию и методично переигрывает соперников в окончаниях.',
    };
  }
  if (dna.positional >= 68 && dna.tacticalRisk <= 52) {
    return {
      archetype: 'Позиционный стратег',
      summary:
        'Силён в профилактике, контроле центра и удушении контригры; редко идёт на неоправданный риск.',
    };
  }
  if (dna.repertoireWidth >= 68 && dna.endgameStability >= 64) {
    return {
      archetype: 'Универсальный практик',
      summary:
        'Гибкий дебютный репертуар и высокая устойчивость во всех фазах: подстраивается под позицию и давит в долгих партиях.',
    };
  }
  if (dna.aggression >= 64 && dna.positional >= 60) {
    return {
      archetype: 'Динамичный универсал',
      summary:
        'Сочетает крепкую позиционную базу с резкими тактическими выпадами и давлением по всей доске.',
    };
  }
  if (dna.trades >= 68) {
    return {
      archetype: 'Прагматичный упрощенец',
      summary:
        'Предпочитает форсированные размены и быстрый переход к малофигурным позициям, избегая хаоса.',
    };
  }
  return {
    archetype: 'Сбалансированный клубный игрок',
    summary:
      'Играет разнообразно без жёсткого перекоса в одну крайность; ключевые точки роста и слабости видны в конкретных дебютах и фазах.',
  };
}

function buildAntiOpeningPlan(line: {
  ecoCode: string;
  name: string;
  playerColor: Color;
  gamesCount: number;
  winRate: number;
  isWeakness: boolean;
  isStrength: boolean;
}, dna: StyleDna): string {
  const ecoLetter = line.ecoCode[0];
  if (line.isWeakness) {
    return `Уязвимая ветка (${line.winRate}% в ${line.gamesCount} парт.): смело идите в эту позицию и перехватывайте инициативу.`;
  }
  if (line.isStrength && line.gamesCount >= 3) {
    return `Коронная схема (${line.winRate}%): лучше увести соперника на раннем ходу в боковую ветку, чем играть его главную теорию.`;
  }
  if (ecoLetter === 'B') {
    return dna.aggression >= 68
      ? 'Полуоткрытый дебют с острой борьбой: контролируйте центральные поля и не допускайте флангового штурма.'
      : 'Полуоткрытая структура: используйте активность фигур и боковые анти-системы для сбивания подготовки.';
  }
  if (ecoLetter === 'C') {
    return dna.trades >= 60
      ? 'Открытый дебют: сохраняйте ферзей и сложную фигурную игру, не соглашайтесь на ранние размены.'
      : 'Открытый центр: своевременная рокировка и борьба за линию e/d нейтрализуют раннее давление.';
  }
  if (ecoLetter === 'D' || ecoLetter === 'E') {
    return 'Закрытая/индийская структура: готовьте своевременный пешечный подрыв в центре (c5/e5 или c4/e4), чтобы не оказаться в пассиве.';
  }
  return 'Фланговое начало: занимайте центр пешками и развивайте лёгкие фигуры на активные стоянки.';
}

export interface BuildProfileOptions {
  id?: string;
  name: string;
  playerMatchName?: string;
  subtitle?: string;
  isLegend?: boolean;
  isSelf?: boolean;
  avatarBadge?: string;
  eraOrRating?: string;
  externalSource?: ExternalAccountBinding;
}

export function buildOpponentProfile(
  allGames: GameRecord[],
  opts: BuildProfileOptions
): OpponentProfile {
  const matcher = opts.playerMatchName ?? opts.name;
  const matchedEntries: Array<{ game: GameRecord; color: Color }> = [];

  for (const g of allGames) {
    const isW = matchPlayerName(g.white, matcher);
    const isB = matchPlayerName(g.black, matcher);
    if (isW && !isB) matchedEntries.push({ game: g, color: 'w' });
    else if (isB && !isW) matchedEntries.push({ game: g, color: 'b' });
    else if (isW && isB) {
      // Self-play fallback
      matchedEntries.push({ game: g, color: 'w' });
    }
  }

  let wWins = 0, wDraws = 0, wLosses = 0;
  let bWins = 0, bDraws = 0, bLosses = 0;

  let totalPlayerMoves = 0;
  let totalGamePlies = 0;
  let checksCount = 0;
  let kingZoneMoves = 0;
  let middlegameMoves = 0;
  let flankPawnStormMoves = 0;
  let forwardPieceMoves = 0;
  let nonPawnMoves = 0;

  let capturesCount = 0;
  let equalTradesCount = 0;
  let queenTradeGames = 0;
  let queenTradePlySum = 0;
  let queenTradePlyCount = 0;

  let sacrificesCount = 0;
  let oppositeCastlingGames = 0;
  let castledGames = 0;
  let safeEarlyCastlingGames = 0;
  let shortDecisiveGames = 0;
  let decisiveGames = 0;

  let centerMoves = 0;
  let openingPlayerMoves = 0;
  let hangingLeftCount = 0;
  let fianchettoOrProphylaxis = 0;
  let pawnStructureSamples = 0;
  let pawnStructurePenaltySum = 0;

  let endgameGamesReached = 0;
  let endgamePointsEarned = 0;
  let longGamesReached = 0;
  let longGamesPoints = 0;

  const eloSamples: number[] = [];
  let analyzedGamesCount = 0;

  const openingPhase = createEmptyPhase();
  const middlePhase = createEmptyPhase();
  const endgamePhase = createEmptyPhase();
  const opCp: number[] = [], midCp: number[] = [], endCp: number[] = [];
  const opAcc: number[] = [], midAcc: number[] = [], endAcc: number[] = [];

  // Book map: fenKey -> uci -> stats
  const bookW = new Map<string, Map<string, BookMoveEntry & { cpSum: number; cpCount: number }>>();
  const bookB = new Map<string, Map<string, BookMoveEntry & { cpSum: number; cpCount: number }>>();

  // ECO opening summaries per color
  const ecoBucket = new Map<
    string,
    {
      ecoCode: string;
      name: string;
      ruName?: string;
      playerColor: Color;
      gamesCount: number;
      scoreSum: number;
      scoredGames: number;
      cpSum: number;
      cpCount: number;
      movesSan: string[];
      movesUci: string[];
      fenEnd: string;
      variants: Map<
        string,
        {
          count: number;
          name: string;
          ruName?: string;
          movesSan: string[];
          movesUci: string[];
          fenEnd: string;
        }
      >;
    }
  >();

  // Entropy buckets for repertoire width
  const firstMoveCountsW = new Map<string, number>();
  const ecoCodeCounts = new Map<string, number>();

  const puzzles: OpponentPuzzle[] = [];

  for (const { game, color } of matchedEntries) {
    const score = gameResultScoreForColor(game.result, color);
    if (color === 'w') {
      if (score === 1) wWins++;
      else if (score === 0.5) wDraws++;
      else if (score === 0) wLosses++;
      if (game.whiteElo && Number.isFinite(game.whiteElo) && game.whiteElo > 0) {
        eloSamples.push(game.whiteElo);
      }
    } else {
      if (score === 1) bWins++;
      else if (score === 0.5) bDraws++;
      else if (score === 0) bLosses++;
      if (game.blackElo && Number.isFinite(game.blackElo) && game.blackElo > 0) {
        eloSamples.push(game.blackElo);
      }
    }

    const isStandardStart = normalizeFenKey(game.initialFen || '') === START_FEN_KEY;

    if (game.analyzed) analyzedGamesCount++;
    const plies = Math.max(0, game.mainlineIds.length - 1);
    totalGamePlies += plies;

    if (score === 1 || score === 0) {
      decisiveGames++;
      if (plies <= 68 && score === 1) shortDecisiveGames++;
    }
    if (plies >= 80 && score !== null) {
      longGamesReached++;
      longGamesPoints += score;
    }

    let whiteCastleSide: 'K' | 'Q' | null = null;
    let blackCastleSide: 'K' | 'Q' | null = null;
    let playerCastledByPly28 = false;
    let queensTraded = false;
    let reachedEndgame = false;
    let gameOpeningCpSum = 0;
    let gameOpeningCpCnt = 0;

    // Detect deepest ECO on mainline
    let detectedEco = game.eco;
    if (!detectedEco) {
      const limit = Math.min(game.mainlineIds.length - 1, 30);
      for (let i = limit; i >= 1; i--) {
        const nd = game.nodes[game.mainlineIds[i]];
        if (!nd) continue;
        const hit = lookupEcoSync(nd.fen, nd.ply);
        if (hit) {
          detectedEco = hit;
          break;
        }
      }
    }

    for (let i = 1; i < game.mainlineIds.length; i++) {
      const node: MoveNode | undefined = game.nodes[game.mainlineIds[i]];
      if (!node || !node.from || !node.to) continue;

      // Track castling for both sides
      if (node.san.startsWith('O-O-O')) {
        if (node.color === 'w') whiteCastleSide = 'Q';
        else blackCastleSide = 'Q';
      } else if (node.san.startsWith('O-O')) {
        if (node.color === 'w') whiteCastleSide = 'K';
        else blackCastleSide = 'K';
      }

      // Check queen removal
      if (!queensTraded && !node.fen.split(' ')[0].includes('Q') && !node.fen.split(' ')[0].includes('q')) {
        queensTraded = true;
        queenTradeGames++;
        queenTradePlySum += node.ply;
        queenTradePlyCount++;
      }

      const phase = getGamePhase(node.fenBefore, node.ply);
      if (phase === 'endgame') reachedEndgame = true;

      // Check auto-puzzles from opponent's opponent (punish / defend / self_blunder)
      if (node.cpLoss !== undefined && node.bestMoveUci && node.bestMoveSan) {
        if (node.color === color && node.cpLoss >= 145 && puzzles.length < 24) {
          if (opts.isSelf) {
            // Self-dossier: replay BEFORE own blunder
            puzzles.push({
              id: `puz_${game.id}_${node.ply}_self`,
              kind: 'self_blunder',
              fen: node.fenBefore,
              sideToMove: color,
              opponentMoveSan: node.san,
              bestMoveUci: node.bestMoveUci,
              bestMoveSan: node.bestMoveSan,
              pvSan: node.bestLineSan ?? [node.bestMoveSan],
              cpSwing: node.cpLoss,
              gameTitle: game.title,
              moveNumber: node.moveNumber,
              hint: `Вы сыграли ${node.san} (потеря ${(node.cpLoss / 100).toFixed(1)}). Найдите сильнейший ход.`,
            });
          } else {
            // Opponent blundered -> next node's bestMove punishes it!
            const nextNode = game.nodes[game.mainlineIds[i + 1]];
            const punishUci = nextNode?.bestMoveUci;
            const punishSan = nextNode?.bestMoveSan;
            if (punishUci && punishSan) {
              puzzles.push({
                id: `puz_${game.id}_${node.ply}_punish`,
                kind: 'punish',
                fen: node.fen,
                sideToMove: color === 'w' ? 'b' : 'w',
                opponentMoveSan: node.san,
                opponentMoveFrom: node.from,
                opponentMoveTo: node.to,
                bestMoveUci: punishUci,
                bestMoveSan: punishSan,
                pvSan: nextNode?.bestLineSan ?? [punishSan],
                cpSwing: node.cpLoss,
                gameTitle: game.title,
                moveNumber: node.moveNumber,
                hint: `Соперник ошибся ходом ${node.san}. Накажите его типичный просчёт!`,
              });
            }
          }
        } else if (
          !opts.isSelf &&
          node.color !== color &&
          node.cpLoss >= 165 &&
          puzzles.length < 24
        ) {
          // Enemy blundered against profiled opponent -> learn to defend against opponent's signature pressure
          puzzles.push({
            id: `puz_${game.id}_${node.ply}_defend`,
            kind: 'defend',
            fen: node.fenBefore,
            sideToMove: node.color,
            bestMoveUci: node.bestMoveUci,
            bestMoveSan: node.bestMoveSan,
            pvSan: node.bestLineSan ?? [node.bestMoveSan],
            cpSwing: node.cpLoss,
            gameTitle: game.title,
            moveNumber: node.moveNumber,
            hint: `Здесь противник ${opts.name} ошибся (${node.san}) и попал под атаку. Найдите точную защиту!`,
          });
        }
      }

      if (node.color !== color) continue;

      // === Profiled player's own move metrics ===
      totalPlayerMoves++;

      if (isStandardStart && node.ply === 1 && color === 'w') {
        firstMoveCountsW.set(node.san, (firstMoveCountsW.get(node.san) ?? 0) + 1);
      }

      // Opening book recording (up to ply 24 = move 12) for standard-start games only
      if (isStandardStart && node.ply <= 24) {
        const fenKey = normalizeFenKey(node.fenBefore);
        const targetBook = color === 'w' ? bookW : bookB;
        let moveMap = targetBook.get(fenKey);
        if (!moveMap) {
          moveMap = new Map();
          targetBook.set(fenKey, moveMap);
        }
        let entry = moveMap.get(node.uci);
        if (!entry) {
          entry = {
            uci: node.uci,
            san: node.san,
            count: 0,
            wins: 0,
            draws: 0,
            losses: 0,
            winRate: 50,
            cpSum: 0,
            cpCount: 0,
          };
          moveMap.set(node.uci, entry);
        }
        entry.count++;
        if (score === 1) entry.wins++;
        else if (score === 0.5) entry.draws++;
        else if (score === 0) entry.losses++;
        if (node.cpLoss !== undefined) {
          entry.cpSum += node.cpLoss;
          entry.cpCount++;
        }
      }

      // Phase tracking
      const phaseObj =
        phase === 'opening' ? openingPhase : phase === 'middlegame' ? middlePhase : endgamePhase;
      phaseObj.moveCount++;
      if (node.cpLoss !== undefined) {
        const acc = Math.max(0, Math.min(100, 100 - node.cpLoss * 0.28));
        if (phase === 'opening') {
          opCp.push(node.cpLoss);
          opAcc.push(acc);
          gameOpeningCpSum += node.cpLoss;
          gameOpeningCpCnt++;
        } else if (phase === 'middlegame') {
          midCp.push(node.cpLoss);
          midAcc.push(acc);
        } else {
          endCp.push(node.cpLoss);
          endAcc.push(acc);
        }
        if (node.classification === 'blunder') phaseObj.blunders++;
        else if (node.classification === 'mistake') phaseObj.mistakes++;
        else if (node.classification === 'inaccuracy') phaseObj.inaccuracies++;
      }

      if (node.san.includes('+') || node.san.includes('#')) {
        checksCount++;
      }

      if ((node.san.startsWith('O-O') || node.san.startsWith('O-O-O')) && node.ply <= 28) {
        playerCastledByPly28 = true;
      }

      // Inspect exact piece transition on chess.js
      let beforeChess: Chess;
      let afterChess: Chess;
      try {
        beforeChess = new Chess(node.fenBefore);
        afterChess = new Chess(node.fen);
      } catch {
        continue;
      }

      const moving = beforeChess.get(node.from);
      const captured = beforeChess.get(node.to);
      const fromRC = squareToRC(node.from);
      const toRC = squareToRC(node.to);

      if (captured) {
        capturesCount++;
        if (
          moving &&
          moving.type !== 'p' &&
          Math.abs(PIECE_VALUE[moving.type as PieceSymbol] - PIECE_VALUE[captured.type as PieceSymbol]) <= 0.6
        ) {
          equalTradesCount++;
        }
      }

      if (moving && moving.type !== 'p') {
        nonPawnMoves++;
        const intoEnemyHalf = color === 'w' ? toRC.r <= 3 : toRC.r >= 4;
        if (intoEnemyHalf) forwardPieceMoves++;
      }

      // Middlegame aggression & king zone pressure
      if (phase === 'middlegame') {
        middlegameMoves++;
        const enemyKingSq = findKingSquare(afterChess, color === 'w' ? 'b' : 'w');
        if (enemyKingSq) {
          const kRC = squareToRC(enemyKingSq);
          const dist = Math.max(Math.abs(toRC.r - kRC.r), Math.abs(toRC.c - kRC.c));
          if (dist <= 2) kingZoneMoves++;
          // Flank pawn storm toward enemy king
          if (
            moving?.type === 'p' &&
            Math.abs(toRC.c - kRC.c) <= 2 &&
            ((color === 'w' && toRC.r <= 4) || (color === 'b' && toRC.r >= 3))
          ) {
            flankPawnStormMoves++;
          }
        }
      }

      // Opening center control & prophylaxis
      if (phase === 'opening') {
        openingPlayerMoves++;
        if (CENTER_SQUARES.has(node.to)) centerMoves++;
        if (
          (moving?.type === 'p' &&
            (node.to === 'g3' || node.to === 'b3' || node.to === 'h3' || node.to === 'a3' ||
             node.to === 'g6' || node.to === 'b6' || node.to === 'h6' || node.to === 'a6')) ||
          (moving?.type === 'b' && (node.to === 'g2' || node.to === 'b2' || node.to === 'g7' || node.to === 'b7'))
        ) {
          fianchettoOrProphylaxis++;
        }
      }

      // Sacrifice / sharp tactical shot detection
      if (moving && moving.type !== 'p' && moving.type !== 'k' && node.ply >= 8) {
        const hangingAfter = findHangingPieces(node.fen);
        const selfLeftHanging = hangingAfter.filter(
          (h) => h.color === color && h.type !== 'p' && (h.severity === 'undefended' || h.severity === 'en-prise')
        );
        if (selfLeftHanging.some((h) => h.square === node.to)) {
          const capVal = captured ? PIECE_VALUE[captured.type as PieceSymbol] : 0;
          if (PIECE_VALUE[moving.type as PieceSymbol] > capVal + 0.5) {
            // If engine says not a blunder OR player won/drew, treat as tactical sacrifice
            if (node.classification !== 'blunder' && (node.cpLoss === undefined || node.cpLoss < 150)) {
              sacrificesCount++;
            } else {
              hangingLeftCount++;
            }
          }
        } else if (selfLeftHanging.length > 0 && node.ply >= 10) {
          hangingLeftCount++;
        }
      }

      // Sample pawn structure around ply 20
      if (node.ply === 20 || node.ply === 21) {
        const filesWithPawns = Array(8).fill(0);
        const b = afterChess.board();
        for (let r = 0; r < 8; r++) {
          for (let c = 0; c < 8; c++) {
            if (b[r][c]?.color === color && b[r][c]?.type === 'p') filesWithPawns[c]++;
          }
        }
        let penalty = 0;
        for (let c = 0; c < 8; c++) {
          if (filesWithPawns[c] >= 2) penalty += filesWithPawns[c] - 1; // doubled pawns
          if (
            filesWithPawns[c] > 0 &&
            (c === 0 || filesWithPawns[c - 1] === 0) &&
            (c === 7 || filesWithPawns[c + 1] === 0)
          ) {
            penalty += 0.6; // isolated pawn
          }
        }
        pawnStructureSamples++;
        pawnStructurePenaltySum += penalty;
      }

      void fromRC;
    }

    if (whiteCastleSide && blackCastleSide && whiteCastleSide !== blackCastleSide) {
      oppositeCastlingGames++;
    }
    if ((color === 'w' && whiteCastleSide) || (color === 'b' && blackCastleSide)) {
      castledGames++;
    }
    if (playerCastledByPly28) safeEarlyCastlingGames++;

    if (reachedEndgame && score !== null) {
      endgameGamesReached++;
      endgamePointsEarned += score;
    }

    // Group opening repertoire lines (standard-start games only)
    if (isStandardStart && detectedEco) {
      const familyKey = `${color}_${detectedEco.code}`;
      ecoCodeCounts.set(detectedEco.code.slice(0, 2), (ecoCodeCounts.get(detectedEco.code.slice(0, 2)) ?? 0) + 1);
      const existing = ecoBucket.get(familyKey);
      // Slice strictly to the verified ECO ply — never pull unverified post-ECO moves
      // from a single game (which may include random opponent blunders).
      const ecoPly =
        detectedEco.ply > 0
          ? Math.min(game.mainlineIds.length - 1, detectedEco.ply)
          : Math.min(game.mainlineIds.length - 1, 4);
      const sliceNodes = game.mainlineIds
        .slice(1, ecoPly + 1)
        .map((id) => game.nodes[id])
        .filter((nd): nd is MoveNode => Boolean(nd));
      const movesSan = sliceNodes.map((nd) => nd.san);
      const movesUci = sliceNodes.map((nd) => nd.uci);
      const fenEnd = sliceNodes[sliceNodes.length - 1]?.fen ?? game.initialFen;
      const variantKey = movesUci.join(' ');

      if (!existing) {
        const variants = new Map<
          string,
          {
            count: number;
            name: string;
            ruName?: string;
            movesSan: string[];
            movesUci: string[];
            fenEnd: string;
          }
        >();
        variants.set(variantKey, {
          count: 1,
          name: detectedEco.name,
          ruName: detectedEco.ruName,
          movesSan,
          movesUci,
          fenEnd,
        });
        ecoBucket.set(familyKey, {
          ecoCode: detectedEco.code,
          name: detectedEco.name,
          ruName: detectedEco.ruName,
          playerColor: color,
          gamesCount: 1,
          scoreSum: score ?? 0.5,
          scoredGames: score !== null ? 1 : 0,
          cpSum: gameOpeningCpSum,
          cpCount: gameOpeningCpCnt,
          movesSan,
          movesUci,
          fenEnd,
          variants,
        });
      } else {
        existing.gamesCount++;
        if (score !== null) {
          existing.scoreSum += score;
          existing.scoredGames++;
        }
        existing.cpSum += gameOpeningCpSum;
        existing.cpCount += gameOpeningCpCnt;
        const vEntry = existing.variants.get(variantKey);
        if (vEntry) {
          vEntry.count++;
        } else {
          existing.variants.set(variantKey, {
            count: 1,
            name: detectedEco.name,
            ruName: detectedEco.ruName,
            movesSan,
            movesUci,
            fenEnd,
          });
        }
      }
    }
  }

  const nGames = Math.max(1, matchedEntries.length);
  const nMoves = Math.max(1, totalPlayerMoves);

  // Raw behavioral rates
  const checkRatePer100 = (checksCount / nMoves) * 100;
  const captureRatePer100 = (capturesCount / nMoves) * 100;
  const equalTradeRatePer100 = (equalTradesCount / nMoves) * 100;
  const kingZoneRate = middlegameMoves > 0 ? kingZoneMoves / middlegameMoves : 0.14;
  const flankStormRate = middlegameMoves > 0 ? flankPawnStormMoves / middlegameMoves : 0.04;
  const forwardRate = nonPawnMoves > 0 ? forwardPieceMoves / nonPawnMoves : 0.35;
  const queenTradeRate = queenTradeGames / nGames;
  const avgQueenTradePly = queenTradePlyCount > 0 ? queenTradePlySum / queenTradePlyCount : 50;
  const earlyQueenTradeBonus = queenTradeRate * Math.max(0, (54 - avgQueenTradePly) / 36);
  const oppositeCastlingRate = oppositeCastlingGames / nGames;
  const sacrificeRatePer10Games = (sacrificesCount / nGames) * 10;
  const shortDecisiveRate = decisiveGames > 0 ? shortDecisiveGames / decisiveGames : 0.25;
  const centerRate = openingPlayerMoves > 0 ? centerMoves / openingPlayerMoves : 0.3;
  const prophyRate = openingPlayerMoves > 0 ? fianchettoOrProphylaxis / openingPlayerMoves : 0.08;
  const avgPawnPenalty = pawnStructureSamples > 0 ? pawnStructurePenaltySum / pawnStructureSamples : 1.4;
  const safeCastleRate = safeEarlyCastlingGames / nGames;
  const hangingRate = hangingLeftCount / nMoves;

  // Shannon entropy for repertoire width (blends 1st-move diversity + ECO-letter family diversity)
  let ecoEntropy = 0;
  const totalEco = [...ecoCodeCounts.values()].reduce((a, b) => a + b, 0);
  if (totalEco > 0) {
    for (const c of ecoCodeCounts.values()) {
      const p = c / totalEco;
      ecoEntropy -= p * Math.log2(p);
    }
  }
  let firstWEntropy = 0;
  const totalFirstW = [...firstMoveCountsW.values()].reduce((a, b) => a + b, 0);
  if (totalFirstW > 0) {
    for (const c of firstMoveCountsW.values()) {
      const p = c / totalFirstW;
      firstWEntropy -= p * Math.log2(p);
    }
  }

  // Calibrated Style DNA (0..100) — centered so styles differentiate sharply on radar
  const aggression = clamp(
    8 +
      checkRatePer100 * 3.1 +
      kingZoneRate * 118 +
      flankStormRate * 165 +
      forwardRate * 30 +
      oppositeCastlingRate * 26 -
      earlyQueenTradeBonus * 26
  );

  const trades = clamp(
    6 +
      captureRatePer100 * 1.35 +
      equalTradeRatePer100 * 2.7 +
      earlyQueenTradeBonus * 42 +
      (queenTradeRate - 0.5) * 26
  );

  const tacticalRisk = clamp(
    14 +
      sacrificeRatePer10Games * 5.6 +
      oppositeCastlingRate * 38 +
      shortDecisiveRate * 34 +
      checkRatePer100 * 1.5 -
      prophyRate * 54 -
      earlyQueenTradeBonus * 22
  );

  const positional = clamp(
    34 +
      centerRate * 46 +
      prophyRate * 92 +
      safeCastleRate * 18 -
      avgPawnPenalty * 9.5 -
      hangingRate * 115 +
      Math.min(14, (totalGamePlies / nGames - 55) * 0.3)
  );

  const repertoireWidth = clamp(
    14 +
      Math.min(48, ecoEntropy * 12.5) +
      Math.min(34, firstWEntropy * 17.5)
  );

  const finalOpening = finalizePhase(openingPhase, opCp, opAcc);
  const finalMiddle = finalizePhase(middlePhase, midCp, midAcc);
  const finalEndgame = finalizePhase(endgamePhase, endCp, endAcc);
  const hasEngineData = opCp.length + midCp.length + endCp.length > 0;

  let endgameStability: number;
  if (hasEngineData && finalEndgame.accuracy !== undefined) {
    const blunderPenalty =
      (finalEndgame.blunders / Math.max(1, finalEndgame.moveCount)) * 180;
    endgameStability = clamp(finalEndgame.accuracy - blunderPenalty);
  } else {
    const egScore = endgameGamesReached > 0 ? endgamePointsEarned / endgameGamesReached : 0.52;
    const longScore = longGamesReached > 0 ? longGamesPoints / longGamesReached : egScore;
    endgameStability = clamp(
      34 + egScore * 38 + longScore * 18 + (endgameGamesReached / nGames) * 10 - hangingRate * 90
    );
  }

  const styleDna: StyleDna = {
    aggression,
    trades,
    tacticalRisk,
    positional,
    repertoireWidth,
    endgameStability,
  };

  // Convert books to sorted arrays
  const finalizeBook = (
    raw: Map<string, Map<string, BookMoveEntry & { cpSum: number; cpCount: number }>>
  ): Record<string, BookMoveEntry[]> => {
    const out: Record<string, BookMoveEntry[]> = {};
    for (const [fenKey, mMap] of raw.entries()) {
      const entries: BookMoveEntry[] = [...mMap.values()]
        .map((e) => ({
          uci: e.uci,
          san: e.san,
          count: e.count,
          wins: e.wins,
          draws: e.draws,
          losses: e.losses,
          winRate: e.count > 0 ? Math.round(((e.wins + e.draws * 0.5) / e.count) * 100) : 50,
          avgCpLoss: e.cpCount > 0 ? Math.round(e.cpSum / e.cpCount) : undefined,
        }))
        .sort((a, b) => b.count - a.count);
      out[fenKey] = entries;
    }
    return out;
  };

  const openingBookWhite = finalizeBook(bookW);
  const openingBookBlack = finalizeBook(bookB);

  // Build top openings lists for White & Black
  const allOpeningLines: OpeningLineSummary[] = [...ecoBucket.values()]
    .map((o) => {
      const winRate = o.scoredGames > 0 ? Math.round((o.scoreSum / o.scoredGames) * 100) : 50;
      const avgCpLoss = o.cpCount > 0 ? Math.round(o.cpSum / o.cpCount) : undefined;
      const isWeakness =
        (o.gamesCount >= 2 && winRate <= 42) || (avgCpLoss !== undefined && avgCpLoss >= 62);
      const isStrength =
        o.gamesCount >= 2 && winRate >= 64 && (avgCpLoss === undefined || avgCpLoss <= 45);
      // Select the most frequent clean ECO prefix for this ECO bucket
      // (tie-break: shorter, more general ECO trunk).
      const bestVariant = [...o.variants.values()].sort(
        (a, b) => b.count - a.count || a.movesUci.length - b.movesUci.length
      )[0];
      const name = bestVariant?.name ?? o.name;
      const ruName = bestVariant?.ruName ?? o.ruName;
      const movesSan = bestVariant?.movesSan ?? o.movesSan;
      const movesUci = bestVariant?.movesUci ?? o.movesUci;
      const fenEnd = bestVariant?.fenEnd ?? o.fenEnd;
      return {
        id: `${o.playerColor}_${o.ecoCode}`,
        ecoCode: o.ecoCode,
        name,
        ruName,
        playerColor: o.playerColor,
        gamesCount: o.gamesCount,
        winRate,
        avgCpLoss,
        isWeakness,
        isStrength,
        movesSan,
        movesUci,
        fenEnd,
        antiPlan: buildAntiOpeningPlan(
          {
            ecoCode: o.ecoCode,
            name,
            playerColor: o.playerColor,
            gamesCount: o.gamesCount,
            winRate,
            isWeakness,
            isStrength,
          },
          styleDna
        ),
      };
    })
    .sort((a, b) => b.gamesCount - a.gamesCount);

  const topOpeningsWhite = allOpeningLines.filter((o) => o.playerColor === 'w').slice(0, 8);
  const topOpeningsBlack = allOpeningLines.filter((o) => o.playerColor === 'b').slice(0, 8);

  // Estimated Elo
  let estimatedElo = 1500;
  if (eloSamples.length > 0) {
    estimatedElo = Math.round(eloSamples.reduce((a, b) => a + b, 0) / eloSamples.length);
  } else if (hasEngineData) {
    const allCp = [...opCp, ...midCp, ...endCp];
    const acpl = allCp.reduce((a, b) => a + b, 0) / Math.max(1, allCp.length);
    estimatedElo = clamp(2550 - acpl * 15, 800, 2750);
  } else if (opts.isLegend) {
    estimatedElo = 2700;
  }

  // Synthesize concrete Strengths, Weaknesses & Gameplan Tips
  const strengths: TraitBullet[] = [];
  const weaknesses: TraitBullet[] = [];
  const gameplanTips: string[] = [];

  if (styleDna.aggression >= 68) {
    strengths.push({
      kind: 'strength',
      title: 'Острая атака на короля',
      metric: `Агрессия ${styleDna.aggression}/100`,
      detail: `Частые шахи (${checkRatePer100.toFixed(1)} на 100 ходов) и давление на зону короля соперника.`,
    });
    gameplanTips.push(
      'Не оставляйте короля в центре и уходите от разносторонних рокировок: ранний размен ферзей гасит атакующий потенциал соперника.'
    );
  }

  if (styleDna.tacticalRisk >= 65) {
    strengths.push({
      kind: 'strength',
      title: 'Готовность к жертвам и осложнениям',
      metric: `Риск ${styleDna.tacticalRisk}/100`,
      detail: `Регулярно идёт на материальный дисбаланс ради инициативы (${sacrificeRatePer10Games.toFixed(1)} острых жертв на 10 партий).`,
    });
    weaknesses.push({
      kind: 'weakness',
      title: 'Уязвимость к холодной защите и контратаке',
      metric: `Риск ${styleDna.tacticalRisk}/100`,
      detail: 'Перегибая палку в атаке, склонен оставлять слабости в тылу и уступать в спокойных структурах.',
    });
    gameplanTips.push(
      'Принимайте некорректные жертвы только после точного счёта на 3 хода вперёд; возвращайте лишний материал ради перехода в выигранный эндшпиль.'
    );
  }

  if (styleDna.positional >= 66) {
    strengths.push({
      kind: 'strength',
      title: 'Сильная позиционная дисциплина',
      metric: `Позиционность ${styleDna.positional}/100`,
      detail: 'Аккуратная пешечная структура, своевременная профилактика и стабильный контроль центра.',
    });
    gameplanTips.push(
      'Не ввязывайтесь в пассивное маневрирование — ищите динамическую контригру и пешечные подрывы, пока соперник не зажал позицию.'
    );
  }

  if (styleDna.trades >= 64) {
    strengths.push({
      kind: 'strength',
      title: 'Уверенное упрощение и размены',
      metric: `Размены ${styleDna.trades}/100`,
      detail: `Ферзи уходят с доски в ${Math.round(queenTradeRate * 100)}% партий (в среднем к ${Math.round(avgQueenTradePly / 2)}-му ходу).`,
    });
    gameplanTips.push(
      'Уклоняйтесь от шаблонных разменов: сохраняйте ферзей и сложные многофигурные позиции, где соперник теряет привычный комфорт.'
    );
  }

  if (styleDna.endgameStability >= 68) {
    strengths.push({
      kind: 'strength',
      title: 'Высокая техника в эндшпиле',
      metric: `Эндшпиль ${styleDna.endgameStability}/100`,
      detail: hasEngineData && finalEndgame.accuracy
        ? `Точность в окончаниях ${finalEndgame.accuracy}% при минимуме грубых ошибок.`
        : 'Уверенно реализует минимальный перевес и держит тяжёлые окончания в долгих партиях.',
    });
  } else if (styleDna.endgameStability <= 54 || (hasEngineData && (finalEndgame.accuracy ?? 100) < (finalOpening.accuracy ?? 100) - 6)) {
    weaknesses.push({
      kind: 'weakness',
      title: 'Просадка в эндшпиле',
      metric: hasEngineData && finalEndgame.accuracy ? `Точность ${finalEndgame.accuracy}%` : `Эндшпиль ${styleDna.endgameStability}/100`,
      detail: 'В малофигурных окончаниях точность падает заметнее, чем в дебюте и миттельшпиле.',
    });
    gameplanTips.push(
      'Смело переводите партию в эндшпиль — в технической стадии соперник чаще допускает неточности.'
    );
  }

  if (styleDna.repertoireWidth <= 48) {
    weaknesses.push({
      kind: 'weakness',
      title: 'Узкий, предсказуемый дебютный репертуар',
      metric: `Ширина ${styleDna.repertoireWidth}/100`,
      detail: 'Часто повторяет одни и те же дебютные схемы — удобно готовить точечный анти-дебют и боковые линии.',
    });
    gameplanTips.push(
      'Подготовьте 1–2 принципиальные боковые линии против его главных дебютов — узкий репертуар плохо терпит ранние сюрпризы.'
    );
  } else if (styleDna.repertoireWidth >= 70) {
    strengths.push({
      kind: 'strength',
      title: 'Широкий дебютный кругозор',
      metric: `Ширина ${styleDna.repertoireWidth}/100`,
      detail: 'Гибко меняет дебютные схемы, сложно поймать на одну домашнюю заготовку.',
    });
  }

  if (hasEngineData && finalMiddle.blunders > 0) {
    weaknesses.push({
      kind: 'weakness',
      title: 'Тактические зевки в миттельшпиле',
      metric: `${finalMiddle.blunders} зевк. / ${finalMiddle.mistakes} ошиб.`,
      detail: `Средняя потеря в миттельшпиле ${finalMiddle.avgCpLoss ?? 0} cp — под тактическим давлением допускает просчёты.`,
    });
  }

  // Add concrete weak opening bullets
  const weakOpenings = allOpeningLines.filter((o) => o.isWeakness).slice(0, 2);
  for (const wo of weakOpenings) {
    weaknesses.push({
      kind: 'weakness',
      title: `Уязвимость: ${wo.ecoCode} ${wo.ruName ?? wo.name}`,
      metric: `${wo.winRate}% (${wo.gamesCount} парт.)`,
      detail: `За ${wo.playerColor === 'w' ? 'белых' : 'чёрных'} в этой ветке заметно ниже средний результат.`,
    });
  }

  // Surface color asymmetry if black or white noticeably lags (>= 12% gap)
  const wStats = makeColorStats(wWins, wDraws, wLosses);
  const bStats = makeColorStats(bWins, bDraws, bLosses);
  if (wStats.games >= 3 && bStats.games >= 3 && Math.abs(wStats.winRate - bStats.winRate) >= 12) {
    const weakerSide = wStats.winRate < bStats.winRate ? 'белыми' : 'чёрными';
    const weakPct = Math.min(wStats.winRate, bStats.winRate);
    const strongPct = Math.max(wStats.winRate, bStats.winRate);
    weaknesses.push({
      kind: 'weakness',
      title: `Просадка игры ${weakerSide}`,
      metric: `${weakPct}% против ${strongPct}%`,
      detail: `Заметная разница результативности по цвету: против него ${weakerSide} проще навязать неудобный сценарий.`,
    });
  }

  // Guarantee non-empty informative lists even on tiny 1–2 game samples
  if (strengths.length === 0) {
    strengths.push({
      kind: 'strength',
      title: 'Ровный практический стиль',
      metric: `${matchedEntries.length} парт.`,
      detail: 'Загрузите больше партий или запустите «Глубокий скан Stockfish» для выявления тонких паттернов.',
    });
  }
  if (weaknesses.length === 0) {
    weaknesses.push({
      kind: 'weakness',
      title: 'Нет явных статистических дыр без движка',
      metric: hasEngineData ? 'Высокая точность' : 'Нужен скан SF',
      detail: hasEngineData
        ? 'Ошибки минимальны — основной ресурс победы лежит в подготовке точечных анти-дебютов и длительном давлении.'
        : 'Запустите «Глубокий скан Stockfish», чтобы найти точные фазовые просадки и сгенерировать задачи на наказание ошибок.',
    });
  }
  if (gameplanTips.length === 0) {
    gameplanTips.push(
      'Изучите частотное дерево дебютов соперника ниже и отработайте 1–2 боковые ветки, где его статистика ниже средней.'
    );
  }

  const { archetype, summary } = classifyArchetype(styleDna);

  const slug = matcher.toLowerCase().replace(/[^a-z0-9а-яё]+/gi, '_').replace(/^_+|_+$/g, '');

  return {
    id: opts.id ?? `opp_${slug || Date.now().toString(36)}`,
    name: opts.name,
    playerMatchName: matcher,
    subtitle: opts.subtitle,
    isLegend: opts.isLegend,
    isSelf: opts.isSelf,
    avatarBadge: opts.avatarBadge,
    eraOrRating: opts.eraOrRating,
    externalSource: opts.externalSource,
    sourceGamesCount: matchedEntries.length,
    analyzedGamesCount,
    estimatedElo,
    updatedAt: Date.now(),
    styleArchetype: archetype,
    styleSummary: summary,
    styleDna,
    whiteStats: makeColorStats(wWins, wDraws, wLosses),
    blackStats: makeColorStats(bWins, bDraws, bLosses),
    phaseStats: {
      opening: finalOpening,
      middlegame: finalMiddle,
      endgame: finalEndgame,
      hasEngineData,
    },
    openingBookWhite,
    openingBookBlack,
    topOpeningsWhite,
    topOpeningsBlack,
    strengths: strengths.slice(0, 4),
    weaknesses: weaknesses.slice(0, 4),
    gameplanTips: gameplanTips.slice(0, 4),
    puzzles: puzzles.sort((a, b) => b.cpSwing - a.cpSwing).slice(0, 16),
    gameIds: matchedEntries.map((e) => e.game.id),
    rawMetrics: {
      avgGamePlies: Math.round(totalGamePlies / nGames),
      queenTradeRate: Math.round(queenTradeRate * 100) / 100,
      avgQueenTradePly: Math.round(avgQueenTradePly),
      checkRatePer100: Math.round(checkRatePer100 * 10) / 10,
      captureRatePer100: Math.round(captureRatePer100 * 10) / 10,
      oppositeCastlingRate: Math.round(oppositeCastlingRate * 100) / 100,
      kingAttackRate: Math.round(kingZoneRate * 100) / 100,
      sacrificeRatePer10Games: Math.round(sacrificeRatePer10Games * 10) / 10,
    },
  };
}

/**
 * Runs deep Stockfish WASM batch analysis across up to `maxGames` unanalyzed games
 * of an opponent profile to populate true phase ACPL and auto-generate punish/defend puzzles.
 */
export async function deepScanOpponentGames(
  games: GameRecord[],
  profile: OpponentProfile,
  opts: {
    maxGames?: number;
    depth?: number;
    onProgress?: (info: { gameIndex: number; totalGames: number; gameTitle: string; pct: number }) => void;
    onGameAnalyzed?: (g: GameRecord) => void;
    signal?: AbortSignal;
  } = {}
): Promise<{ updatedGames: GameRecord[]; updatedProfile: OpponentProfile }> {
  const maxGames = opts.maxGames ?? 6;
  const depth = opts.depth ?? 10;
  const matching = games.filter((g) => profile.gameIds.includes(g.id));
  const targets = matching.filter((g) => !g.analyzed).slice(0, maxGames);

  const updatedMap = new Map<string, GameRecord>(games.map((g) => [g.id, g]));

  for (let idx = 0; idx < targets.length; idx++) {
    if (opts.signal?.aborted) throw new DOMException('Scan aborted', 'AbortError');
    const g = targets[idx];
    const analyzed = await analyzeFullGame(g, {
      depth,
      signal: opts.signal,
      onProgress: (p) => {
        const overallPct = Math.round(((idx + p.completed / Math.max(1, p.total)) / Math.max(1, targets.length)) * 100);
        opts.onProgress?.({
          gameIndex: idx + 1,
          totalGames: targets.length,
          gameTitle: g.title,
          pct: overallPct,
        });
      },
    });
    updatedMap.set(analyzed.id, analyzed);
    opts.onGameAnalyzed?.(analyzed);
  }

  const nextGames = [...updatedMap.values()];
  const updatedProfile = buildOpponentProfile(nextGames, {
    id: profile.id,
    name: profile.name,
    playerMatchName: profile.playerMatchName,
    subtitle: profile.subtitle,
    isLegend: profile.isLegend,
    isSelf: profile.isSelf,
    avatarBadge: profile.avatarBadge,
    eraOrRating: profile.eraOrRating,
    externalSource: profile.externalSource,
  });

  return { updatedGames: nextGames, updatedProfile };
}

export { CORE_CENTER };
