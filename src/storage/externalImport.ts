import type { GameRecord } from '../types/chess';
import { parseMultiPgn } from '../chess/pgnParser';

export interface ExternalImportOptions {
  platform: 'lichess' | 'chesscom';
  username: string;
  maxGames?: number;
  perfType?: string; // e.g. 'blitz,rapid,classical'
  signal?: AbortSignal;
  timeoutMs?: number;
}

const DEFAULT_FETCH_TIMEOUT_MS = 20_000;
const MAX_CHESSCOM_ARCHIVES = 24;

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function makeTimeoutError(timeoutMs: number): Error {
  return new Error(`Превышено время ожидания ответа сервера (${Math.round(timeoutMs / 1000)} с).`);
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
      res = await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (timedOut) throw makeTimeoutError(safeTimeout);
      if (isAbortError(err) || controller.signal.aborted) {
        throw new DOMException('Импорт отменён.', 'AbortError');
      }
      throw new Error('Ошибка сети при загрузке партий. Проверьте подключение к интернету.');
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
      throw new Error('Ошибка чтения ответа сервера при загрузке партий.');
    }
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function importExternalGames(opts: ExternalImportOptions): Promise<GameRecord[]> {
  const username = opts.username.trim();
  const maxGames = Math.min(Math.max(Math.round(opts.maxGames ?? 20), 1), 100);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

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
    const url = `https://lichess.org/api/games/user/${encodeURIComponent(username)}?${params.toString()}`;
    const { body: pgnText } = await fetchAndReadWithTimeout<string>(
      url,
      { headers: { Accept: 'application/x-chess-pgn' } },
      {
        signal: opts.signal,
        timeoutMs,
        mode: 'text',
        onResponse: (res) => {
          if (res.status === 404) {
            throw new Error(`Игрок «${username}» не найден на Lichess.`);
          }
          if (res.status === 429) {
            throw new Error('Lichess временно ограничил запросы (429). Подождите минуту.');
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
  const archivesUrl = `https://api.chess.com/pub/player/${encodeURIComponent(username.toLowerCase())}/games/archives`;
  const { body: archJson } = await fetchAndReadWithTimeout<{ archives?: unknown }>(
    archivesUrl,
    {},
    {
      signal: opts.signal,
      timeoutMs,
      mode: 'json',
      onResponse: (archRes) => {
        if (archRes.status === 404) {
          throw new Error(`Игрок «${username}» не найден на Chess.com.`);
        }
        if (archRes.status === 429) {
          throw new Error('Chess.com временно ограничил запросы (429). Подождите немного.');
        }
        if (!archRes.ok) {
          throw new Error(`Ошибка Chess.com API: HTTP ${archRes.status}`);
        }
        return 'read';
      },
    }
  );
  const archives = Array.isArray(archJson?.archives)
    ? archJson.archives.filter(
        (u): u is string => typeof u === 'string' && u.startsWith('https://api.chess.com/')
      )
    : [];
  if (archives.length === 0) {
    throw new Error(`У игрока «${username}» нет архивов партий на Chess.com.`);
  }

  const pgns: string[] = [];
  const allowedPerfs =
    opts.perfType && opts.perfType !== 'all'
      ? new Set(opts.perfType.split(',').map((s) => s.trim()))
      : null;

  // Fetch from most recent month backwards (capped to avoid excessive sequential requests)
  const oldestIdx = Math.max(0, archives.length - MAX_CHESSCOM_ARCHIVES);
  for (let i = archives.length - 1; i >= oldestIdx && pgns.length < maxGames; i--) {
    if (opts.signal?.aborted) {
      throw new DOMException('Импорт отменён.', 'AbortError');
    }
    let stopOnRateLimit = false;
    const { body: mJson } = await fetchAndReadWithTimeout<{
      games?: Array<{ pgn?: string; rules?: string; time_class?: string }>;
    }>(
      archives[i],
      {},
      {
        signal: opts.signal,
        timeoutMs,
        mode: 'json',
        onResponse: (mRes) => {
          if (mRes.status === 429) {
            if (pgns.length > 0) {
              stopOnRateLimit = true;
              return 'skip';
            }
            throw new Error('Chess.com временно ограничил запросы (429). Подождите немного.');
          }
          return mRes.ok ? 'read' : 'skip';
        },
      }
    );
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
