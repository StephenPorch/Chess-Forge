import { Chess } from 'chess.js';
import type { EngineLine } from '../types/chess';

export interface AnalyzeOptions {
  depth?: number;
  multiPv?: number;
  movetime?: number;
  onUpdate?: (lines: EngineLine[]) => void;
  signal?: AbortSignal;
}

export interface EvalResult {
  fen: string;
  depth: number;
  lines: EngineLine[];
  bestMoveUci?: string;
}

export interface WorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  addEventListener(type: 'error', listener: (ev: { message?: string }) => void): void;
  removeEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  removeEventListener(type: 'error', listener: (ev: { message?: string }) => void): void;
  terminate(): void;
}

export interface StockfishClientOptions {
  workerFactory?: () => WorkerLike;
  initTimeoutMs?: number;
  readyTimeoutMs?: number;
  searchTimeoutMs?: number;
  drainTimeoutMs?: number;
}

function uciLineToSan(fen: string, uciMoves: string[], maxMoves = 10): string[] {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const uci of uciMoves.slice(0, maxMoves)) {
    if (uci.length < 4) break;
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promotion = uci.length > 4 ? uci[4] : undefined;
    try {
      const mv = chess.move({ from, to, promotion });
      if (!mv) break;
      out.push(mv.san);
    } catch {
      break;
    }
  }
  return out;
}

export function parseInfoLine(raw: string, turn: 'w' | 'b', fen: string): EngineLine | null {
  if (!raw.startsWith('info ') || raw.startsWith('info string ')) return null;
  if (/\b(?:upperbound|lowerbound)\b/.test(raw)) return null;

  const depthMatch = raw.match(/\bdepth (\d+)/);
  const multipvMatch = raw.match(/\bmultipv (\d+)/);
  const scoreMatch = raw.match(/\bscore (cp|mate) (-?\d+)/);
  const pvMatch = raw.match(/\bpv\s+(.+)$/);

  if (!depthMatch || !scoreMatch || !pvMatch) return null;

  const depth = parseInt(depthMatch[1], 10);
  const multipv = multipvMatch ? parseInt(multipvMatch[1], 10) : 1;
  const rawVal = parseInt(scoreMatch[2], 10);
  if (!Number.isFinite(depth) || !Number.isFinite(multipv) || !Number.isFinite(rawVal)) {
    return null;
  }

  // Normalize UCI side-to-move score to White's perspective
  const sign = turn === 'w' ? 1 : -1;
  const scoreCp = scoreMatch[1] === 'cp' ? rawVal * sign : undefined;
  let scoreMate: number | undefined;
  if (scoreMatch[1] === 'mate') {
    // UCI `score mate 0` means the side to move is checkmated -> opposing side won
    scoreMate = rawVal === 0 ? (turn === 'w' ? -1 : 1) : rawVal * sign;
  }

  const pvUci = pvMatch[1].trim().split(/\s+/).filter(Boolean);
  const pvSan = uciLineToSan(fen, pvUci, 10);

  return {
    multipv,
    depth,
    scoreCp,
    scoreMate,
    pvUci,
    pvSan,
  };
}

export class StockfishClient {
  private worker: WorkerLike | null = null;
  private readyPromise: Promise<void> | null = null;
  private initTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingInitReject: ((err: Error) => void) | null = null;
  private activeWorkerCleanup: (() => void) | null = null;
  private listeners = new Set<(line: string) => void>();
  private crashListeners = new Set<(err: Error) => void>();
  private cache = new Map<string, EvalResult>();
  private searchQueue: Promise<unknown> = Promise.resolve();
  private activeJobId = 0;
  private isSearching = false;
  private stopSent = false;
  private bestmoveDrainListener: ((line: string) => void) | null = null;

  private readonly workerFactory: () => WorkerLike;
  private readonly initTimeoutMs: number;
  private readonly readyTimeoutMs: number;
  private readonly searchTimeoutMs: number;
  private readonly drainTimeoutMs: number;

  constructor(opts: StockfishClientOptions = {}) {
    this.workerFactory =
      opts.workerFactory ??
      (() => new Worker(this.getWorkerUrl()) as unknown as WorkerLike);
    this.initTimeoutMs = opts.initTimeoutMs ?? 15000;
    this.readyTimeoutMs = opts.readyTimeoutMs ?? 6000;
    this.searchTimeoutMs = opts.searchTimeoutMs ?? 30000;
    this.drainTimeoutMs = opts.drainTimeoutMs ?? 2000;
  }

  private getWorkerUrl(): string {
    return new URL('./stockfish/stockfish-19-lite-single.js', window.location.href).toString();
  }

  private clearInitTimer(): void {
    if (this.initTimer !== null) {
      clearTimeout(this.initTimer);
      this.initTimer = null;
    }
  }

  private resetWorker(reason = 'Stockfish worker reset'): void {
    const oldWorker = this.worker;
    const rejectInit = this.pendingInitReject;
    const cleanupWorker = this.activeWorkerCleanup;

    this.clearInitTimer();
    this.pendingInitReject = null;
    this.activeWorkerCleanup = null;
    this.worker = null;
    this.readyPromise = null;
    this.isSearching = false;
    this.stopSent = false;
    this.bestmoveDrainListener = null;

    const err = new Error(reason);
    const pendingCrash = [...this.crashListeners];
    this.crashListeners.clear();
    this.listeners.clear();

    try {
      cleanupWorker?.();
    } catch {
      // ignore listener removal errors
    }

    try {
      oldWorker?.terminate();
    } catch {
      // ignore termination errors
    }

    if (rejectInit) {
      try {
        rejectInit(err);
      } catch {
        // ignore callback errors
      }
    }

    for (const fn of pendingCrash) {
      try {
        fn(err);
      } catch {
        // ignore callback errors
      }
    }
  }

  private sendStopOnce(): void {
    if (this.worker && this.isSearching && !this.stopSent) {
      this.stopSent = true;
      this.send('stop');
    }
  }

  private attachBestmoveDrainWatcher(): void {
    if (this.bestmoveDrainListener || !this.isSearching) return;
    const drain = (line: string) => {
      if (line.startsWith('bestmove ')) {
        this.isSearching = false;
        this.stopSent = false;
        this.listeners.delete(drain);
        this.bestmoveDrainListener = null;
      }
    };
    this.bestmoveDrainListener = drain;
    this.listeners.add(drain);
  }

  private clearBestmoveDrainWatcher(): void {
    if (this.bestmoveDrainListener) {
      this.listeners.delete(this.bestmoveDrainListener);
      this.bestmoveDrainListener = null;
    }
  }

  async init(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;

    const promise = new Promise<void>((resolve, reject) => {
      let w: WorkerLike;
      try {
        w = this.workerFactory();
      } catch (err) {
        this.readyPromise = null;
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      this.worker = w;
      let initialized = false;
      let gotUciOk = false;
      let settled = false;

      let timer: ReturnType<typeof setTimeout> | null = null;
      const clearLocalTimer = () => {
        if (timer !== null) {
          clearTimeout(timer);
          if (this.initTimer === timer) {
            this.initTimer = null;
          }
          timer = null;
        }
      };

      const settleResolve = () => {
        if (settled) return;
        settled = true;
        clearLocalTimer();
        if (this.pendingInitReject === settleReject) {
          this.pendingInitReject = null;
        }
        resolve();
      };

      const settleReject = (err: Error) => {
        if (settled) return;
        settled = true;
        clearLocalTimer();
        if (this.pendingInitReject === settleReject) {
          this.pendingInitReject = null;
        }
        reject(err);
      };

      this.pendingInitReject = settleReject;

      timer = setTimeout(() => {
        if (settled || initialized || this.worker !== w) return;
        this.resetWorker('Stockfish init timeout');
        settleReject(new Error('Stockfish init timeout'));
      }, this.initTimeoutMs);
      this.initTimer = timer;

      const onMessage = (ev: MessageEvent) => {
        // Ignore events from an already-replaced worker
        if (this.worker !== w) return;
        const text = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;

          if (!initialized) {
            if (!gotUciOk && line === 'uciok') {
              gotUciOk = true;
              w.postMessage('setoption name Hash value 32');
              w.postMessage('isready');
            } else if (gotUciOk && line === 'readyok') {
              initialized = true;
              settleResolve();
            }
            continue;
          }

          // Snapshot listeners so removals during dispatch never skip sibling handlers
          for (const fn of [...this.listeners]) {
            fn(line);
          }
        }
      };

      const onError = (err: { message?: string }) => {
        if (this.worker !== w) return;
        const errorMsg = `Stockfish Worker error: ${err?.message ?? 'unknown'}`;
        clearLocalTimer();
        this.resetWorker(errorMsg);
        if (!initialized) {
          settleReject(new Error(errorMsg));
        }
      };

      w.addEventListener('message', onMessage);
      w.addEventListener('error', onError);
      this.activeWorkerCleanup = () => {
        w.removeEventListener('message', onMessage);
        w.removeEventListener('error', onError);
      };

      try {
        w.postMessage('uci');
      } catch (err) {
        clearLocalTimer();
        this.resetWorker('Stockfish postMessage failed');
        settleReject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    this.readyPromise = promise;
    return promise;
  }

  private send(cmd: string): void {
    this.worker?.postMessage(cmd);
  }

  private waitFor(predicate: (line: string) => boolean, timeoutMs: number): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.listeners.delete(onLine);
        this.crashListeners.delete(onCrash);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Stockfish timeout'));
      }, timeoutMs);

      const onLine = (line: string) => {
        if (settled) return;
        if (predicate(line)) {
          settled = true;
          cleanup();
          resolve(line);
        }
      };

      const onCrash = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      this.listeners.add(onLine);
      this.crashListeners.add(onCrash);
    });
  }

  /**
   * Ensures any previously interrupted search has drained its `bestmove` and
   * the engine responds to `isready` before starting a fresh search.
   * Automatically recreates the Worker if the previous search stalled or crashed.
   */
  private async syncBeforeSearch(multiPv: number): Promise<void> {
    const syncOnce = async () => {
      await this.init();

      if (this.isSearching) {
        this.clearBestmoveDrainWatcher();
        const drainPromise = this.waitFor((l) => l.startsWith('bestmove '), this.drainTimeoutMs);
        this.sendStopOnce();
        await drainPromise;
        this.isSearching = false;
        this.stopSent = false;
      }

      const readyWait = this.waitFor((l) => l === 'readyok', this.readyTimeoutMs);
      this.send(`setoption name MultiPV value ${multiPv}`);
      this.send('isready');
      await readyWait;
    };

    try {
      await syncOnce();
    } catch {
      // Worker stalled or crashed — terminate and recreate cleanly once
      this.resetWorker('Stockfish sync failed, restarting worker');
      await syncOnce();
    }
  }

  async analyzePosition(fen: string, opts: AnalyzeOptions = {}): Promise<EvalResult> {
    if (opts.signal?.aborted) {
      return { fen, depth: 0, lines: [] };
    }

    const depth = Math.max(1, Math.min(30, Math.round(opts.depth ?? 14)));
    const multiPv = Math.max(1, Math.min(10, Math.round(opts.multiPv ?? 3)));
    const movetime =
      opts.movetime !== undefined && Number.isFinite(opts.movetime) && opts.movetime > 0
        ? Math.max(10, Math.round(opts.movetime))
        : undefined;

    const cacheKey = `${fen}|${depth}|${multiPv}`;
    const cached = this.cache.get(cacheKey);
    if (cached && !movetime) {
      opts.onUpdate?.(cached.lines);
      return cached;
    }

    // Validate FEN up front before queuing work or interrupting active jobs
    let chess: Chess;
    try {
      chess = new Chess(fen);
    } catch {
      return { fen, depth: 0, lines: [] };
    }

    if (chess.isGameOver()) {
      let scoreMate: number | undefined;
      let scoreCp: number | undefined = 0;
      if (chess.isCheckmate()) {
        scoreCp = undefined;
        // Side to move is checkmated
        scoreMate = chess.turn() === 'w' ? -1 : 1;
      }
      const terminalLine: EngineLine = {
        multipv: 1,
        depth: 0,
        scoreCp,
        scoreMate,
        pvUci: [],
        pvSan: [],
      };
      const result: EvalResult = { fen, depth: 0, lines: [terminalLine] };
      opts.onUpdate?.([terminalLine]);
      return result;
    }

    const jobId = ++this.activeJobId;

    // Promptly nudge any active search to stop so our newer job begins sooner
    this.sendStopOnce();

    const run = async (): Promise<EvalResult> => {
      if (opts.signal?.aborted || jobId !== this.activeJobId) {
        return { fen, depth: 0, lines: [] };
      }

      await this.syncBeforeSearch(multiPv);

      if (opts.signal?.aborted || jobId !== this.activeJobId) {
        return { fen, depth: 0, lines: [] };
      }

      const turn = chess.turn();
      const linesByIdx = new Map<number, EngineLine>();
      let maxDepth = 0;

      return await new Promise<EvalResult>((resolve, reject) => {
        let finished = false;
        let lastEmit = 0;
        const timeoutMs = movetime ? movetime + 8000 : this.searchTimeoutMs;

        const cleanup = () => {
          clearTimeout(searchTimer);
          this.listeners.delete(onLine);
          this.crashListeners.delete(onCrash);
          opts.signal?.removeEventListener('abort', onAbort);
        };

        const finish = (bestMoveUci?: string, completedNormally = true) => {
          if (finished) return;
          finished = true;
          cleanup();
          const sorted = [...linesByIdx.values()].sort((a, b) => a.multipv - b.multipv);
          const res: EvalResult = { fen, depth: maxDepth, lines: sorted, bestMoveUci };
          const isActiveJob = jobId === this.activeJobId && !opts.signal?.aborted;
          if (completedNormally && isActiveJob && sorted.length > 0 && maxDepth >= depth && !movetime) {
            if (this.cache.size >= 600) {
              const firstKey = this.cache.keys().next().value;
              if (firstKey) this.cache.delete(firstKey);
            }
            this.cache.set(cacheKey, res);
          }
          resolve(res);
        };

        const searchTimer = setTimeout(() => {
          if (finished) return;
          finished = true;
          cleanup();
          this.resetWorker('Stockfish search timeout');
          reject(new Error('Stockfish search timeout'));
        }, timeoutMs);

        const onCrash = (err: Error) => {
          if (finished) return;
          finished = true;
          cleanup();
          reject(err);
        };

        const onAbort = () => {
          if (finished) return;
          // Keep isSearching=true until `bestmove` drains so the next job never reads stale output
          this.attachBestmoveDrainWatcher();
          this.sendStopOnce();
          finish(undefined, false);
        };

        opts.signal?.addEventListener('abort', onAbort, { once: true });

        const onLine = (line: string) => {
          if (finished) return;
          if (line.startsWith('bestmove ')) {
            this.isSearching = false;
            this.stopSent = false;
            const parts = line.split(/\s+/);
            const bm = parts[1] && parts[1] !== '(none)' ? parts[1] : undefined;
            const sorted = [...linesByIdx.values()].sort((a, b) => a.multipv - b.multipv);
            if (sorted.length > 0 && !opts.signal?.aborted && jobId === this.activeJobId) {
              opts.onUpdate?.(sorted);
            }
            finish(bm, true);
            return;
          }
          const parsed = parseInfoLine(line, turn, fen);
          if (parsed) {
            linesByIdx.set(parsed.multipv, parsed);
            if (parsed.depth > maxDepth) maxDepth = parsed.depth;
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (opts.onUpdate && !opts.signal?.aborted && (now - lastEmit > 90 || parsed.depth >= depth)) {
              lastEmit = now;
              const sorted = [...linesByIdx.values()].sort((a, b) => a.multipv - b.multipv);
              opts.onUpdate(sorted);
            }
          }
        };

        this.listeners.add(onLine);
        this.crashListeners.add(onCrash);
        this.isSearching = true;
        this.stopSent = false;
        this.send(`position fen ${fen}`);
        if (movetime) {
          this.send(`go movetime ${movetime}`);
        } else {
          this.send(`go depth ${depth}`);
        }
      });
    };

    const next = this.searchQueue.then(run, run);
    this.searchQueue = next.catch(() => {});
    return next;
  }

  /**
   * Computes opponent's strongest threat if side-to-move were to pass (null-move).
   * Returns bestMove UCI for the opposing side, or null if side-to-move is in check.
   */
  async detectThreat(fen: string, depth = 8, signal?: AbortSignal): Promise<string | null> {
    if (signal?.aborted) return null;
    let chess: Chess;
    try {
      chess = new Chess(fen);
    } catch {
      return null;
    }
    if (chess.isGameOver() || chess.inCheck()) return null;

    const parts = fen.split(' ');
    if (parts.length < 4) return null;
    parts[1] = parts[1] === 'w' ? 'b' : 'w';
    parts[3] = '-'; // clear en passant after null move
    const flippedFen = parts.join(' ');

    try {
      const test = new Chess(flippedFen);
      if (test.isGameOver()) return null;
    } catch {
      return null;
    }

    const res = await this.analyzePosition(flippedFen, { depth, multiPv: 1, signal });
    if (signal?.aborted) return null;
    return res.bestMoveUci ?? res.lines[0]?.pvUci[0] ?? null;
  }

  stop(): void {
    this.activeJobId++;
    if (this.worker && this.isSearching) {
      this.attachBestmoveDrainWatcher();
      this.sendStopOnce();
    }
  }

  dispose(): void {
    this.activeJobId++;
    this.resetWorker('Stockfish client disposed');
    this.cache.clear();
  }
}

export const stockfish = new StockfishClient();
