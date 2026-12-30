import type { EngineLine, GameRecord, MoveNode } from '../types/chess';
import type { OpponentProfile } from '../types/scouting';
import { findHangingPieces, PIECE_NAME_RU } from '../chess/boardAnalysis';
import { formatEval } from '../utils/notation';

export type LlmProvider = 'gemini' | 'openai';

export interface LlmCoachConfig {
  provider: LlmProvider;
  apiKey: string;
  model: string;
  baseUrl?: string; // for OpenAI-compatible (OpenRouter, Ollama, etc.)
}

const LLM_STORAGE_KEY = 'cf-byok-llm-config';

export const DEFAULT_LLM_CONFIG: LlmCoachConfig = {
  provider: 'gemini',
  apiKey: '',
  model: 'gemini-2.5-flash',
  baseUrl: 'https://api.openai.com/v1',
};

/**
 * BYOK config is intentionally stored ONLY in browser localStorage and NEVER exported in JSON backups.
 */
export function loadLlmConfig(): LlmCoachConfig {
  try {
    const raw = localStorage.getItem(LLM_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LLM_CONFIG };
    const parsed = JSON.parse(raw) as Partial<LlmCoachConfig>;
    return {
      provider: parsed.provider === 'openai' ? 'openai' : 'gemini',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model:
        typeof parsed.model === 'string' && parsed.model.trim()
          ? parsed.model.trim()
          : parsed.provider === 'openai'
            ? 'gpt-4o-mini'
            : 'gemini-2.5-flash',
      baseUrl:
        typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
          ? parsed.baseUrl.trim()
          : 'https://api.openai.com/v1',
    };
  } catch {
    return { ...DEFAULT_LLM_CONFIG };
  }
}

export function saveLlmConfig(cfg: LlmCoachConfig): void {
  try {
    localStorage.setItem(LLM_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // storage disabled
  }
}

export function clearLlmConfig(): void {
  try {
    localStorage.removeItem(LLM_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function isLlmConfigured(cfg: LlmCoachConfig): boolean {
  return Boolean(cfg.apiKey.trim());
}

/**
 * Builds a strictly grounded system + user prompt from verified Stockfish PV & chess.js board facts,
 * preventing illegal move hallucinations.
 */
export function buildGroundedPositionPrompt(params: {
  game: GameRecord;
  node: MoveNode;
  liveLines: EngineLine[];
  question: string;
}): { system: string; user: string } {
  const { game, node, liveLines, question } = params;
  const hanging = findHangingPieces(node.fen);
  const hangingSummary =
    hanging.length > 0
      ? hanging.map((h) => `${h.color === 'w' ? 'Б' : 'Ч'} ${PIECE_NAME_RU[h.type]} на ${h.square} (${h.severity})`).join('; ')
      : 'нет';

  const sfLinesText =
    liveLines.length > 0
      ? liveLines
          .slice(0, 3)
          .map((l) => `PV${l.multipv} (${formatEval(l.scoreCp, l.scoreMate)}, d${l.depth}): ${l.pvSan.slice(0, 8).join(' ')}`)
          .join('\n')
      : node.bestMoveSan
        ? `Лучший ход по анализу: ${node.bestMoveSan} (${formatEval(node.evalCp, node.evalMate)})`
        : 'Движок ещё не запускался на этой позиции.';

  const system = [
    'Ты — сильный, лаконичный шахматный тренер-гроссмейстер.',
    'Отвечай строго на русском языке, по делу, без воды и штампов (3–6 коротких предложений или 3–4 пункта).',
    'КРИТИЧНОЕ ПРАВИЛО: опирайся ТОЛЬКО на проверенные факты из блока КОНТЕКСТ (FEN, линии Stockfish, висящие фигуры). Не выдумывай нелегальные ходы и не противоречь оценке Stockfish.',
  ].join(' ');

  const user = [
    '=== КОНТЕКСТ ПОЗИЦИИ (ПРОВЕРЕНО STOCKFISH 19) ===',
    `Партия: ${game.white} — ${game.black} (${game.eco ? `${game.eco.code} ${game.eco.ruName ?? game.eco.name}` : game.event})`,
    `Текущий ход: ${node.ply > 0 ? `${node.moveNumber}${node.color === 'b' ? '...' : '.'} ${node.san}` : 'Начальная позиция'}`,
    `FEN: ${node.fen}`,
    `Оценка позиции (со стороны белых): ${formatEval(liveLines[0]?.scoreCp ?? node.evalCp, liveLines[0]?.scoreMate ?? node.evalMate)}`,
    node.classification ? `Классификация хода: ${node.classification} (потеря ${node.cpLoss ?? 0} cp)` : '',
    node.explanation ? `Детерминированный разбор: ${node.explanation}` : '',
    `Висящие/атакованные фигуры: ${hangingSummary}`,
    `Линии Stockfish:\n${sfLinesText}`,
    '=== ВОПРОС УЧЕНИКА ===',
    question.trim(),
  ]
    .filter(Boolean)
    .join('\n');

  return { system, user };
}

export function buildGroundedScoutingPrompt(
  profile: OpponentProfile,
  question?: string
): { system: string; user: string } {
  const dna = profile.styleDna;
  const topW = profile.topOpeningsWhite
    .slice(0, 4)
    .map((o) => `${o.ecoCode} ${o.ruName ?? o.name} (${o.gamesCount} парт., ${o.winRate}%)`)
    .join('; ');
  const topB = profile.topOpeningsBlack
    .slice(0, 4)
    .map((o) => `${o.ecoCode} ${o.ruName ?? o.name} (${o.gamesCount} парт., ${o.winRate}%)`)
    .join('; ');

  const system = [
    'Ты — шахматный секундант, готовящий игрока к матчу против конкретного соперника.',
    'Пиши на русском языке чётко, практично и структурно (без воды): 1) Как сбить с комфорта в дебюте, 2) Как вести миттельшпиль, 3) Главная ловушка или фазовая слабость.',
    'Используй только приведённые метрики, не придумывай несуществующих партий.',
  ].join(' ');

  const user = [
    `=== ДОСЬЕ СОПЕРНИКА: ${profile.name} ===`,
    `Архетип: ${profile.styleArchetype} (~${profile.estimatedElo} Elo, выборка ${profile.sourceGamesCount} партий)`,
    `Style DNA (0–100): Агрессия=${dna.aggression}, Риск=${dna.tacticalRisk}, Размены=${dna.trades}, Позиция=${dna.positional}, Репертуар=${dna.repertoireWidth}, Эндшпиль=${dna.endgameStability}`,
    `Результативность: Белыми ${profile.whiteStats.winRate}% (${profile.whiteStats.games} парт.), Чёрными ${profile.blackStats.winRate}% (${profile.blackStats.games} парт.)`,
    `Частые дебюты белыми: ${topW || 'нет данных'}`,
    `Частые дебюты чёрными: ${topB || 'нет данных'}`,
    `Сильные стороны: ${profile.strengths.map((s) => s.title).join('; ')}`,
    `Слабые места: ${profile.weaknesses.map((w) => w.title).join('; ')}`,
    '=== ЗАПРОС ===',
    question?.trim() || 'Составь конкретный боевой план подготовки на матч против этого соперника.',
  ].join('\n');

  return { system, user };
}

const DEFAULT_LLM_TIMEOUT_MS = 30_000;

function redactSecret(text: string, secret: string): string {
  if (!secret || secret.length < 4) return text;
  return text.split(secret).join('[REDACTED]');
}

export function validateOpenAiBaseUrl(rawUrl?: string): string {
  const candidate = (rawUrl?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('Некорректный Base URL для OpenAI-совместимого API.');
  }
  const isLocal =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('Разрешены только HTTPS-адреса (или HTTP для локального Ollama/localhost).');
  }
  return candidate;
}

function formatHttpError(providerLabel: string, status: number, errText: string, secret: string): Error {
  const safeSnippet = redactSecret(errText, secret).slice(0, 140);
  if (status === 401 || status === 403) {
    return new Error(`${providerLabel}: неверный или отклонённый API-ключ (HTTP ${status}).`);
  }
  if (status === 429) {
    return new Error(`${providerLabel}: превышен лимит запросов (HTTP 429). Попробуйте позже.`);
  }
  return new Error(`${providerLabel} HTTP ${status}${safeSnippet ? `: ${safeSnippet}` : ''}`);
}

export async function askLlmCoach(
  cfg: LlmCoachConfig,
  prompt: { system: string; user: string },
  signal?: AbortSignal,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS
): Promise<string> {
  const apiKey = cfg.apiKey.trim();
  if (!apiKey) {
    throw new Error('API-ключ не задан. Добавьте ключ Gemini или OpenAI в Настройках.');
  }
  if (signal?.aborted) {
    throw new DOMException('Запрос к ИИ-тренеру отменён.', 'AbortError');
  }

  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const safeTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_LLM_TIMEOUT_MS;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, safeTimeout);

  try {
    if (cfg.provider === 'gemini') {
      const model = cfg.model.trim() || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          system_instruction: { parts: [{ text: prompt.system }] },
          contents: [{ role: 'user', parts: [{ text: prompt.user }] }],
          generationConfig: { temperature: 0.35, maxOutputTokens: 700 },
        }),
      });
      if (!res.ok) {
        const errText = await res.text().catch((err) => {
          if (timedOut || controller.signal.aborted) throw err;
          return '';
        });
        throw formatHttpError('Gemini API', res.status, errText, apiKey);
      }
      const json = (await res.json().catch((err) => {
        if (timedOut || controller.signal.aborted) throw err;
        return null;
      })) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      } | null;
      const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
      if (!text) throw new Error('Пустой ответ от Gemini API.');
      return text;
    }

    // OpenAI-compatible Chat Completions
    const base = validateOpenAiBaseUrl(cfg.baseUrl);
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: cfg.model.trim() || 'gpt-4o-mini',
        temperature: 0.35,
        max_tokens: 700,
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch((err) => {
        if (timedOut || controller.signal.aborted) throw err;
        return '';
      });
      throw formatHttpError('OpenAI API', res.status, errText, apiKey);
    }
    const json = (await res.json().catch((err) => {
      if (timedOut || controller.signal.aborted) throw err;
      return null;
    })) as {
      choices?: Array<{ message?: { content?: string } }>;
    } | null;
    const text = json?.choices?.[0]?.message?.content?.trim();
    if (!text) throw new Error('Пустой ответ от API.');
    return text;
  } catch (err) {
    if (timedOut) {
      throw new Error(`Превышено время ожидания ответа от LLM (${Math.round(safeTimeout / 1000)} с).`);
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof Error) {
      throw new Error(redactSecret(err.message, apiKey));
    }
    throw new Error('Ошибка сети при обращении к LLM API.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onExternalAbort);
  }
}
