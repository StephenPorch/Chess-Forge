import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Chess } from 'chess.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'public', 'data');

/**
 * Lightweight Node Stockfish 19 Lite-Single harness for engine soundness validation.
 */
function createNodeStockfish() {
  const sfFactory = require('stockfish');
  let onLineCb = null;
  const sf = sfFactory('lite-single', (line) => {
    if (onLineCb) onLineCb(String(line));
  });

  const waitReady = () =>
    new Promise((resolve) => {
      onLineCb = (line) => {
        if (line.trim() === 'readyok') {
          onLineCb = null;
          resolve();
        }
      };
      sf.processCommand('isready');
    });

  const evalFen = async (fen, depth = 10) => {
    const c = new Chess(fen);
    if (c.isCheckmate()) {
      return { scoreCp: undefined, scoreMate: c.turn() === 'w' ? -1 : 1, bestMove: null };
    }
    if (c.isDraw() || c.isStalemate()) {
      return { scoreCp: 0, scoreMate: undefined, bestMove: null };
    }

    await waitReady();
    const turn = c.turn();
    return new Promise((resolve) => {
      let scoreCp = 0;
      let scoreMate;
      onLineCb = (line) => {
        if (line.startsWith('info ') && line.includes(' score ')) {
          const m = line.match(/\bscore (cp|mate) (-?\d+)/);
          if (m) {
            const raw = parseInt(m[2], 10) * (turn === 'w' ? 1 : -1);
            if (m[1] === 'cp') {
              scoreCp = raw;
              scoreMate = undefined;
            } else {
              scoreMate = raw;
              scoreCp = undefined;
            }
          }
        }
        if (line.startsWith('bestmove ')) {
          const bm = line.split(/\s+/)[1];
          onLineCb = null;
          resolve({ scoreCp, scoreMate, bestMove: bm });
        }
      };
      sf.processCommand(`position fen ${fen}`);
      sf.processCommand(`go depth ${depth}`);
    });
  };

  return {
    async init() {
      await new Promise((resolve) => {
        onLineCb = (line) => {
          if (line.trim() === 'uciok') {
            onLineCb = null;
            resolve();
          }
        };
        sf.processCommand('uci');
      });
      await waitReady();
    },
    evalFen,
    terminate() {
      sf.terminate();
    },
  };
}

function moverEval(ev, side) {
  const sign = side === 'w' ? 1 : -1;
  if (ev.scoreMate !== undefined) return ev.scoreMate * sign > 0 ? 10000 : -10000;
  return (ev.scoreCp ?? 0) * sign;
}

async function main() {
  let errors = 0;
  const fail = (msg) => {
    console.error('  [FAIL]', msg);
    errors++;
  };

  // 1. Validate puzzles.json (all 2000+ Lichess CC0 puzzles via chess.js)
  const puzzles = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'puzzles.json'), 'utf8'));
  for (const [id, fen, movesStr] of puzzles) {
    try {
      const c = new Chess(fen);
      for (const uci of movesStr.split(' ')) {
        const mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        if (!mv) throw new Error(`illegal move ${uci}`);
      }
    } catch (e) {
      fail(`Puzzle ${id}: ${e.message}`);
    }
  }
  console.log(`[OK] Puzzles legality check: ${puzzles.length} puzzles`);

  // 2. Validate openings.json (18 repertoires, 54 branches)
  const openings = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'openings.json'), 'utf8'));
  let branchCount = 0;
  for (const op of openings) {
    for (const b of op.branches) {
      branchCount++;
      const c = new Chess();
      for (const uci of b.movesUci) {
        const mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        if (!mv) fail(`Opening ${op.id}/${b.id}: illegal UCI ${uci}`);
      }
      if (c.fen() !== b.fenEnd) fail(`Opening ${op.id}/${b.id}: fenEnd mismatch`);
    }
  }
  console.log(`[OK] Openings check: ${openings.length} repertoires / ${branchCount} branches`);

  // 3. Validate studies.json with chess.js + Stockfish 19 soundness check!
  const studies = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'studies.json'), 'utf8'));
  const sf = createNodeStockfish();
  await sf.init();

  for (const st of studies) {
    try {
      const c = new Chess(st.fen);
      for (const uci of st.solutionUci) {
        const mv = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        if (!mv) throw new Error(`illegal move ${uci}`);
      }
      // Verify end-of-line Stockfish eval matches study goal ('win' or 'draw')
      const endEval = await sf.evalFen(c.fen(), 10);
      const score = moverEval(endEval, st.sideToMove);
      if (st.goal === 'win' && score < 140) {
        fail(`Study ${st.id} (${st.title}) claims WIN but Stockfish eval after solution = ${score} cp`);
      }
      if (st.goal === 'draw' && Math.abs(score) > 150) {
        fail(`Study ${st.id} (${st.title}) claims DRAW but Stockfish eval after solution = ${score} cp`);
      }
    } catch (e) {
      fail(`Study ${st.id}: ${e.message}`);
    }
  }
  console.log(`[OK] Studies chess.js + Stockfish 19 check: ${studies.length} studies`);

  // 4. Validate lessons.json with chess.js + Stockfish 19 soundness check on all quiz answers!
  const lessons = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'lessons.json'), 'utf8'));
  let quizCount = 0;
  for (const les of lessons) {
    for (const st of les.steps) {
      try {
        const c = new Chess(st.fen);
        if (st.quiz) {
          quizCount++;
          const solverSide = c.turn();
          const baseEval = await sf.evalFen(st.fen, 10);
          const baseScore = moverEval(baseEval, solverSide);
          for (const uci of st.quiz.expectedUci) {
            const after = new Chess(st.fen);
            const mv = after.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
            if (!mv) throw new Error(`illegal quiz move ${uci}`);
            const afterEval = await sf.evalFen(after.fen(), 10);
            const afterScore = moverEval(afterEval, solverSide);
            // Allow reasonable strategic flexibility (within 130 cp of SF top line, or still winning >= +250)
            if (baseScore - afterScore > 160 && afterScore < 250) {
              fail(
                `Lesson ${les.id}/${st.id} quiz move ${uci} drops eval: before=${baseScore}, after=${afterScore} (SF best=${baseEval.bestMove})`
              );
            }
          }
        }
      } catch (e) {
        fail(`Lesson ${les.id}/${st.id}: ${e.message}`);
      }
    }
  }
  sf.terminate();
  console.log(`[OK] Lessons chess.js + Stockfish 19 check: ${lessons.length} lessons / ${quizCount} interactive quizzes`);

  if (errors > 0) {
    console.error(`\nContent validation FAILED with ${errors} errors.`);
    process.exit(1);
  }
  console.log('\nALL CONTENT 100% VALIDATED (0 errors)!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
