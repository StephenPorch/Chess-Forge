import type { GameRecord } from '../types/chess';
import { parseMultiPgn } from '../chess/pgnParser';

export interface ExternalImportOptions {
  platform: 'lichess' | 'chesscom';
  username: string;
  maxGames?: number;
  perfType?: string; // e.g. 'blitz,rapid,classical'
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
  archiveDelayMs?: number;
  onProgress?: (message: string) => void;
}

/**
 * Accepts a raw username, "@username", or full Chess.com / Lichess profile URL
 * and extracts the clean handle.
 */
export function normalizeExternalUsername(
  raw: string,
  platform?: 'lichess' | 'chesscom'
): string {
  let s = raw.trim();
  if (!s) return '';

  // Strip full profile URLs like https://www.chess.com/member/hikaru or https://lichess.org/@/DrNykterstein
  const chessComMatch = s.match(/(?:https?:\/\/)?(?:www\.)?chess\.com\/(?:member|players)\/([^/?#\s]+)/i);
  if (chessComMatch) {
    s = decodeURIComponent(chessComMatch[1]);
  } else {
    const lichessMatch = s.match(/(?:https?:\/\/)?(?:www\.)?lichess\.org\/@\/([^/?#\s]+)/i);
    if (lichessMatch) {
      s = decodeURIComponent(lichessMatch[1]);
    }
  }

  if (s.startsWith('@')) s = s.slice(1);
  if (platform === 'chesscom') {
    return s.trim();
  }
  return s.trim();
}

/**
 * Stable content-based deduplication key so re-syncing Chess.com / Lichess never duplicates games
 * even though parseMultiPgn assigns fresh random IDs.
 */
export function getGameDedupeKey(g: GameRecord): string {
  const link = (g.headers?.Link || g.headers?.GameURL || '').trim().toLowerCase();
  if (/^https?:\/\/(?:www\.)?chess\.com\/game\//i.test(link)) {
    return `url:${link.split('?')[0]}`;
  }
  const site = (g.site || g.headers?.Site || '').trim().toLowerCase();
  if (/^https?:\/\/lichess\.org\/[a-z0-9]{8,12}/i.test(site)) {
    return `url:${site.split('?')[0]}`;
  }
  const moves = g.mainlineIds
    .slice(1, 31)
    .map((id) => g.nodes[id]?.uci ?? '')
    .join(',');
  return `sig:${g.white.trim().toLowerCase()}|${g.black.trim().toLowerCase()}|${(g.date || '').trim()}|${(g.result || '*').trim()}|${moves}`;
}

/**
 * Merges incoming games into existing library without content duplicates.
 * Preserves existing analyzed games and returns both merged list and newly added games.
 */
export function mergeGamesWithoutDuplicates(
  existing: GameRecord[],
  incoming: GameRecord[]
): { merged: GameRecord[]; added: GameRecord[] } {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const g of existing) {
    seenIds.add(g.id);
    seenKeys.add(getGameDedupeKey(g));
  }
  const added: GameRecord[] = [];
  for (const g of incoming) {
    const key = getGameDedupeKey(g);
    if (seenIds.has(g.id) || seenKeys.has(key)) continue;
    seenIds.add(g.id);
    seenKeys.add(key);
    added.push(g);
  }
  return { merged: [...added, ...existing], added };
}

const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2; // 3 total attempts
const DEFAULT_ARCHIVE_DELAY_MS = 280;
const MAX_CHESSCOM_ARCHIVES = 24;
const ARCHIVES_CACHE_TTL_MS = 3 * 60 * 1000;

const chessComArchivesCache = new Map<string, { expiresAt: number; archives: string[] }>();

export function clearExternalImportCache(): void {
  chessComArchivesCache.clear();
}

type RetryableKind = 'network' | 'timeout' | 'rate_limit' | 'server';

class RetryableFetchError extends Error {
  readonly kind: RetryableKind;
  readonly retryAfterMs?: number;

  constructor(message: string, kind: RetryableKind, retryAfterMs?: number) {
    super(message);
    this.name = 'RetryableFetchError';
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function makeTimeoutError(timeoutMs: number): RetryableFetchError {
  return new RetryableFetchError(
    `Превышено время ожидания ответа сервера (${Math.max(1, Math.round(timeoutMs / 1000))} с). Попробуйте меньшую выборку (25 партий) или повторите попытку.`,
    'timeout'
  );
}

function makeNetworkError(platform: 'lichess' | 'chesscom'): RetryableFetchError {
  if (platform === 'chesscom') {
    return new RetryableFetchError(
      'Не удалось связаться с Chess.com (сеть, VPN или лимит Cloudflare). Попробуйте ещё раз, уменьшите выборку до 25 партий или временно смените сеть/VPN.',
      'network'
    );
  }
  return new RetryableFetchError(
    'Ошибка сети при загрузке партий с Lichess. Проверьте подключение к интернету и повторите попытку.',
    'network'
  );
}

function parseRetryAfterMs(res: Response): number | undefined {
  const raw = res.headers?.get?.('retry-after');
  if (!raw) return undefined;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(4000, Math.round(sec * 1000));
  }
  return undefined;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Импорт отменён.', 'AbortError'));
    }
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Импорт отменён.', 'AbortError'));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Импорт отменён.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  isTimedOut: () => boolean,
  timeoutMs: number
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(
      isTimedOut() ? makeTimeoutError(timeoutMs) : new DOMException('Импорт отменён.', 'AbortError')
    );
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        isTimedOut() ? makeTimeoutError(timeoutMs) : new DOMException('Импорт отменён.', 'AbortError')
      );
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Keeps both timeout and external AbortSignal active across the full HTTP lifecycle:
 * connection/headers fetch AND streaming response body read (res.text() / res.json()).
 */
async function fetchAndReadWithTimeout<T>(
  url: string,
  init: RequestInit,
  opts: {
    platform: 'lichess' | 'chesscom';
    signal?: AbortSignal;
    timeoutMs?: number;
    mode: 'text' | 'json';
    onResponse?: (res: Response) => 'read' | 'skip';
  }
): Promise<{ res: Response; body: T | null }> {
  if (opts.signal?.aborted) {
    throw new DOMException('Импорт отменён.', 'AbortError');
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const safeTimeout =
    opts.timeoutMs !== undefined && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_FETCH_TIMEOUT_MS;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, safeTimeout);

  let res: Response | null = null;
  try {
    try {
      res = await fetch(url, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        ...init,
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) throw makeTimeoutError(safeTimeout);
      if (isAbortError(err) || controller.signal.aborted) {
        throw new DOMException('Импорт отменён.', 'AbortError');
      }
      throw makeNetworkError(opts.platform);
    }

    const action = opts.onResponse ? opts.onResponse(res) : 'read';
    if (action === 'skip') {
      try {
        res.body?.cancel?.().catch(() => {});
      } catch {
        // ignore body cancel error
      }
      return { res, body: null };
    }

    try {
      const bodyPromise = opts.mode === 'json' ? res.json() : res.text();
      const body = (await raceWithSignal(
        bodyPromise,
        controller.signal,
        () => timedOut,
        safeTimeout
      )) as T;
      return { res, body };
    } catch (err) {
      try {
        res.body?.cancel?.().catch(() => {});
      } catch {
        // ignore body cancel error
      }
      if (timedOut) throw makeTimeoutError(safeTimeout);
      if (isAbortError(err) || controller.signal.aborted) {
        throw new DOMException('Импорт отменён.', 'AbortError');
      }
      if (opts.mode === 'json' && err instanceof SyntaxError) {
        return { res, body: null };
      }
      throw new RetryableFetchError(
        'Обрыв соединения при чтении ответа сервера. Повторите попытку.',
        'network'
      );
    }
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}

/**
 * Wraps fetchAndReadWithTimeout with bounded exponential backoff retries on transient
 * mobile/VPN/Cloudflare failures (network/CORS-masked 429, HTTP 429, HTTP 5xx, timeout).
 */
async function fetchAndReadWithRetry<T>(
  url: string,
  init: RequestInit,
  opts: {
    platform: 'lichess' | 'chesscom';
    signal?: AbortSignal;
    timeoutMs: number;
    maxRetries: number;
    mode: 'text' | 'json';
    onResponse?: (res: Response) => 'read' | 'skip';
    onRetry?: (attempt: number, totalAttempts: number, kind: RetryableKind) => void;
  }
): Promise<{ res: Response; body: T | null }> {
  const totalAttempts = Math.max(1, Math.min(4, Math.floor(opts.maxRetries) + 1));
  const baseBackoffMs = Math.min(750, Math.max(20, Math.round(opts.timeoutMs / 12)));

  let lastErr: unknown;
  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    try {
      return await fetchAndReadWithTimeout<T>(url, init, {
        platform: opts.platform,
        signal: opts.signal,
        timeoutMs: opts.timeoutMs,
        mode: opts.mode,
        onResponse: opts.onResponse,
      });
    } catch (err) {
      lastErr = err;
      if (isAbortError(err) || opts.signal?.aborted) {
        throw err;
      }
      if (!(err instanceof RetryableFetchError) || attempt >= totalAttempts) {
        throw err;
      }
      opts.onRetry?.(attempt + 1, totalAttempts, err.kind);
      const expDelay = baseBackoffMs * Math.pow(2, attempt - 1);
      const jitter = Math.round(Math.random() * Math.min(250, baseBackoffMs * 0.4));
      const delayMs = err.retryAfterMs ? Math.max(err.retryAfterMs, expDelay) : expDelay + jitter;
      await sleepWithSignal(delayMs, opts.signal);
    }
  }
  throw lastErr;
}

function formatArchiveMonthLabel(archiveUrl: string): string {
  const m = archiveUrl.match(/\/games\/(\d{4})\/(\d{2})$/);
  return m ? `${m[1]}/${m[2]}` : 'архив';
}

export async function importExternalGames(opts: ExternalImportOptions): Promise<GameRecord[]> {
  const username = normalizeExternalUsername(opts.username, opts.platform);
  const maxGames = Math.min(Math.max(Math.round(opts.maxGames ?? 20), 1), 100);
  const timeoutMs =
    opts.timeoutMs !== undefined && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_FETCH_TIMEOUT_MS;
  const maxRetries =
    opts.maxRetries !== undefined && Number.isFinite(opts.maxRetries) && opts.maxRetries >= 0
      ? Math.min(3, Math.floor(opts.maxRetries))
      : DEFAULT_MAX_RETRIES;
  const archiveDelayMs =
    opts.archiveDelayMs !== undefined && Number.isFinite(opts.archiveDelayMs) && opts.archiveDelayMs >= 0
      ? opts.archiveDelayMs
      : timeoutMs < 1000
        ? 0
        : DEFAULT_ARCHIVE_DELAY_MS;

  if (!username) {
    throw new Error('Укажите имя пользователя.');
  }
  if (username.length > 64 || !/^[A-Za-z0-9_-]+$/.test(username)) {
    throw new Error('Имя пользователя может содержать только латинские буквы, цифры, «_» и «-».');
  }

  if (opts.platform === 'lichess') {
    const params = new URLSearchParams({
      max: String(maxGames),
      opening: 'true',
      clocks: 'false',
      evals: 'false',
    });
    if (opts.perfType && opts.perfType !== 'all') {
      params.set('perfType', opts.perfType);
    }
    opts.onProgress?.(`Lichess: загружаю до ${maxGames} партий ${username}...`);
    const url = `https://lichess.org/api/games/user/${encodeURIComponent(username)}?${params.toString()}`;
    const { body: pgnText } = await fetchAndReadWithRetry<string>(
      url,
      { headers: { Accept: 'application/x-chess-pgn' } },
      {
        platform: 'lichess',
        signal: opts.signal,
        timeoutMs,
        maxRetries,
        mode: 'text',
        onRetry: (nextAttempt, total) => {
          opts.onProgress?.(`Lichess: сбой сети, повтор (${nextAttempt}/${total})...`);
        },
        onResponse: (res) => {
          if (res.status === 404) {
            throw new Error(`Игрок «${username}» не найден на Lichess.`);
          }
          if (res.status === 429) {
            throw new RetryableFetchError(
              'Lichess временно ограничил запросы (429). Подождите минуту.',
              'rate_limit',
              parseRetryAfterMs(res)
            );
          }
          if (res.status >= 500 && res.status <= 599) {
            throw new RetryableFetchError(`Временная ошибка Lichess API: HTTP ${res.status}`, 'server');
          }
          if (!res.ok) {
            throw new Error(`Ошибка Lichess API: HTTP ${res.status}`);
          }
          return 'read';
        },
      }
    );
    const parsed = parseMultiPgn(pgnText ?? '', 'lichess');
    if (parsed.length === 0) {
      throw new Error(`У игрока «${username}» нет доступных стандартных партий.`);
    }
    return parsed;
  }

  // Chess.com Public API
  const userKey = username.toLowerCase();
  const cached = chessComArchivesCache.get(userKey);
  let archives: string[];

  if (cached && cached.expiresAt > Date.now()) {
    archives = cached.archives;
  } else {
    opts.onProgress?.(`Chess.com: запрашиваю список архивов ${username}...`);
    const archivesUrl = `https://api.chess.com/pub/player/${encodeURIComponent(userKey)}/games/archives`;
    const { body: archJson } = await fetchAndReadWithRetry<{ archives?: unknown }>(
      archivesUrl,
      {},
      {
        platform: 'chesscom',
        signal: opts.signal,
        timeoutMs,
        maxRetries,
        mode: 'json',
        onRetry: (nextAttempt, total) => {
          opts.onProgress?.(`Chess.com: нестабильный ответ, повтор (${nextAttempt}/${total})...`);
        },
        onResponse: (archRes) => {
          if (archRes.status === 404) {
            throw new Error(`Игрок «${username}» не найден на Chess.com.`);
          }
          if (archRes.status === 429) {
            throw new RetryableFetchError(
              'Chess.com временно ограничил запросы (429). Подождите 15–30 секунд и попробуйте снова.',
              'rate_limit',
              parseRetryAfterMs(archRes)
            );
          }
          if (archRes.status >= 500 && archRes.status <= 599) {
            throw new RetryableFetchError(
              `Временная ошибка Chess.com API: HTTP ${archRes.status}`,
              'server'
            );
          }
          if (!archRes.ok) {
            throw new Error(`Ошибка Chess.com API: HTTP ${archRes.status}`);
          }
          return 'read';
        },
      }
    );
    archives = Array.isArray(archJson?.archives)
      ? archJson.archives.filter(
          (u): u is string => typeof u === 'string' && u.startsWith('https://api.chess.com/')
        )
      : [];
    if (archives.length > 0) {
      chessComArchivesCache.set(userKey, {
        expiresAt: Date.now() + ARCHIVES_CACHE_TTL_MS,
        archives,
      });
    }
  }

  if (archives.length === 0) {
    throw new Error(`У игрока «${username}» нет архивов партий на Chess.com.`);
  }

  const pgns: string[] = [];
  const allowedPerfs =
    opts.perfType && opts.perfType !== 'all'
      ? new Set(
          opts.perfType
            .split(',')
            .map((s) => s.trim())
            .flatMap((s) => (s === 'classical' ? ['classical', 'rapid', 'daily'] : [s]))
        )
      : null;

  // Fetch from most recent month backwards with gentle pacing so Cloudflare/mobile VPN
  // does not rate-limit bursts, and preserve already-collected games on later drops.
  const oldestIdx = Math.max(0, archives.length - MAX_CHESSCOM_ARCHIVES);
  let fetchedArchives = 0;

  for (let i = archives.length - 1; i >= oldestIdx && pgns.length < maxGames; i--) {
    if (opts.signal?.aborted) {
      throw new DOMException('Импорт отменён.', 'AbortError');
    }
    if (fetchedArchives > 0 && archiveDelayMs > 0) {
      await sleepWithSignal(archiveDelayMs, opts.signal);
    }
    fetchedArchives++;

    const monthLabel = formatArchiveMonthLabel(archives[i]);
    opts.onProgress?.(
      pgns.length > 0
        ? `Chess.com: архив ${monthLabel} (собрано ${pgns.length}/${maxGames} парт.)...`
        : `Chess.com: загружаю архив ${monthLabel}...`
    );

    let mJson: { games?: Array<{ pgn?: string; rules?: string; time_class?: string }> } | null = null;
    let stopOnRateLimit = false;
    try {
      const res = await fetchAndReadWithRetry<{
        games?: Array<{ pgn?: string; rules?: string; time_class?: string }>;
      }>(
        archives[i],
        {},
        {
          platform: 'chesscom',
          signal: opts.signal,
          timeoutMs,
          // Once we already have games, use at most 1 retry on older months to avoid hanging on mobile
          maxRetries: pgns.length > 0 ? Math.min(1, maxRetries) : maxRetries,
          mode: 'json',
          onRetry: (nextAttempt, total) => {
            opts.onProgress?.(`Chess.com (${monthLabel}): повтор (${nextAttempt}/${total})...`);
          },
          onResponse: (mRes) => {
            if (mRes.status === 429) {
              // If we already collected recent games, stop immediately instead of hammering 429
              if (pgns.length > 0) {
                stopOnRateLimit = true;
                return 'skip';
              }
              throw new RetryableFetchError(
                'Chess.com временно ограничил запросы (429). Подождите 15–30 секунд и попробуйте снова.',
                'rate_limit',
                parseRetryAfterMs(mRes)
              );
            }
            if (mRes.status >= 500 && mRes.status <= 599) {
              throw new RetryableFetchError(
                `Временная ошибка Chess.com API: HTTP ${mRes.status}`,
                'server'
              );
            }
            return mRes.ok ? 'read' : 'skip';
          },
        }
      );
      mJson = res.body;
    } catch (err) {
      if (isAbortError(err) || opts.signal?.aborted) {
        throw err;
      }
      // Preserve already-downloaded games instead of discarding the whole batch on a later archive failure
      if (pgns.length > 0) {
        break;
      }
      throw err;
    }
    if (stopOnRateLimit) break;

    if (!mJson) continue;
    const monthGames = (mJson.games ?? []).slice().reverse();
    for (const g of monthGames) {
      if (g.rules && g.rules !== 'chess') continue;
      if (allowedPerfs && g.time_class && !allowedPerfs.has(g.time_class)) {
        continue;
      }
      if (g.pgn) {
        pgns.push(g.pgn);
        if (pgns.length >= maxGames) break;
      }
    }
  }

  if (pgns.length === 0) {
    throw new Error(`Подходящих партий игрока «${username}» на Chess.com не найдено.`);
  }
  return parseMultiPgn(pgns.join('\n\n'), 'chesscom');
}
