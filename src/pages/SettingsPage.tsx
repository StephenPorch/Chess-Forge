import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Download,
  HardDriveDownload,
  KeyRound,
  Loader2,
  Monitor,
  Moon,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import type { BoardThemeId, GameRecord, NotationMode, ThemePreference, UserPreferences } from '../types/chess';
import type { OpponentProfile } from '../types/scouting';
import type { SrsCard, TrainingProfile, WoodpeckerSet } from '../types/training';
import {
  askLlmCoach,
  clearLlmConfig,
  loadLlmConfig,
  saveLlmConfig,
  type LlmCoachConfig,
} from '../engine/llmCoach';
import {
  APP_CACHE_NAME,
  MAX_BACKUP_FILE_BYTES,
  buildBackupPayload,
  validateBackupSnapshot,
  type ValidatedBackupSnapshot,
} from '../storage/db';

interface SettingsPageProps {
  prefs: UserPreferences;
  games: GameRecord[];
  opponents: OpponentProfile[];
  trainingProfile: TrainingProfile;
  srsCards: SrsCard[];
  woodpeckerSets: WoodpeckerSet[];
  onChangePrefs: (next: UserPreferences) => void;
  onImportSnapshot: (snapshot: ValidatedBackupSnapshot) => Promise<void>;
}

const OFFLINE_ASSETS = [
  './data/eco.json',
  './data/legends.json',
  './data/puzzles.json',
  './data/openings.json',
  './data/studies.json',
  './data/lessons.json',
  './stockfish/stockfish-19-lite-single.js',
  './stockfish/stockfish-19-lite-single.wasm',
];

export const SettingsPage: React.FC<SettingsPageProps> = ({
  prefs,
  games,
  opponents,
  trainingProfile,
  srsCards,
  woodpeckerSets,
  onChangePrefs,
  onImportSnapshot,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const llmAbortRef = useRef<AbortController | null>(null);
  const cacheAbortRef = useRef<AbortController | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // BYOK LLM Coach settings (stored strictly in localStorage)
  const [llmCfg, setLlmCfg] = useState<LlmCoachConfig>(() => loadLlmConfig());
  const [llmStatus, setLlmStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [llmTesting, setLlmTesting] = useState(false);

  // Offline PWA cache warm-up
  const [cacheProgress, setCacheProgress] = useState<{ done: number; total: number } | null>(null);
  const [cacheDoneMsg, setCacheDoneMsg] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      llmAbortRef.current?.abort();
      cacheAbortRef.current?.abort();
    };
  }, []);

  const systemIsDark =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;

  const handleSaveLlm = () => {
    saveLlmConfig(llmCfg);
    setLlmStatus({
      kind: 'ok',
      text: llmCfg.apiKey.trim()
        ? 'Настройки ИИ-тренера сохранены локально в браузере (в бэкап .json ключ не попадает).'
        : 'Ключ очищен — используется 100% офлайн-комментатор.',
    });
  };

  const handleTestLlm = async () => {
    llmAbortRef.current?.abort();
    const controller = new AbortController();
    llmAbortRef.current = controller;
    setLlmTesting(true);
    setLlmStatus(null);
    saveLlmConfig(llmCfg);
    try {
      const reply = await askLlmCoach(
        llmCfg,
        {
          system: 'Ответь одним коротким предложением на русском.',
          user: 'Подтверди готовность к шахматному разбору (1. e4 e5).',
        },
        controller.signal
      );
      if (!controller.signal.aborted) {
        setLlmStatus({ kind: 'ok', text: `Соединение активно: «${reply.slice(0, 120)}»` });
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        setLlmStatus({
          kind: 'err',
          text: e instanceof Error ? e.message : 'Ошибка подключения к API.',
        });
      }
    } finally {
      if (llmAbortRef.current === controller) {
        llmAbortRef.current = null;
        setLlmTesting(false);
      }
    }
  };

  const handleWarmOfflineCache = async () => {
    cacheAbortRef.current?.abort();
    const controller = new AbortController();
    cacheAbortRef.current = controller;
    setCacheDoneMsg(null);
    setCacheProgress({ done: 0, total: OFFLINE_ASSETS.length });
    try {
      const cache = 'caches' in window ? await caches.open(APP_CACHE_NAME) : null;
      const assetList: string[] = [
        './',
        './index.html',
        './manifest.webmanifest',
        ...OFFLINE_ASSETS,
      ];

      // Include all Vite-built lazy route JS/CSS chunks from precache-manifest.json
      try {
        const manifestUrl = new URL('./precache-manifest.json', window.location.href).toString();
        const mRes = await fetch(manifestUrl, { cache: 'no-cache', signal: controller.signal });
        if (mRes.ok && mRes.status === 200) {
          if (cache) await cache.put(manifestUrl, mRes.clone());
          const manifest = (await mRes.json()) as { assets?: unknown };
          if (Array.isArray(manifest?.assets)) {
            for (const item of manifest.assets) {
              if (typeof item === 'string' && item.startsWith('./') && !item.includes('..')) {
                assetList.push(item);
              }
            }
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }

      const uniqueAssets = [...new Set(assetList)];
      if (!controller.signal.aborted) {
        setCacheProgress({ done: 0, total: uniqueAssets.length });
      }

      let okCount = 0;
      for (let i = 0; i < uniqueAssets.length; i++) {
        if (controller.signal.aborted) return;
        const url = new URL(uniqueAssets[i], window.location.href).toString();
        try {
          const res = await fetch(url, { signal: controller.signal });
          if (res.ok && res.status === 200 && res.type !== 'opaque') {
            okCount++;
            if (cache) await cache.put(url, res.clone());
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
        }
        if (!controller.signal.aborted) {
          setCacheProgress({ done: i + 1, total: uniqueAssets.length });
        }
      }
      if (!controller.signal.aborted) {
        setCacheDoneMsg(
          okCount === uniqueAssets.length
            ? `Готово к работе без интернета: кэшировано ${okCount}/${uniqueAssets.length} модулей (все разделы приложения, ECO, тактики, этюды, уроки, легенды, Stockfish 19 WASM).`
            : `Кэшировано ${okCount}/${uniqueAssets.length} модулей — часть файлов недоступна, повторите при наличии сети.`
        );
      }
    } catch {
      if (!controller.signal.aborted) {
        setCacheDoneMsg('Не удалось загрузить часть модулей — проверьте подключение.');
      }
    } finally {
      if (cacheAbortRef.current === controller) {
        cacheAbortRef.current = null;
        setCacheProgress(null);
      }
    }
  };

  const handleExportBackup = () => {
    const payload = buildBackupPayload({
      prefs,
      games,
      opponents,
      trainingProfile,
      srsCards,
      woodpeckerSets,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `chessforge-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMsg({
      kind: 'ok',
      text: `Экспортировано: ${games.length} партий, ${opponents.length} досье, ${srsCards.length} SRS`,
    });
  };

  const handleImportBackup = async (file?: File) => {
    if (!file) return;
    try {
      if (file.size > MAX_BACKUP_FILE_BYTES) {
        setMsg({ kind: 'err', text: 'Файл бэкапа слишком большой (лимит 25 МБ).' });
        return;
      }
      const parsed: unknown = JSON.parse(await file.text());
      const snapshot = validateBackupSnapshot(parsed);
      await onImportSnapshot(snapshot);
      const skippedNote =
        snapshot.skippedCount > 0 ? ` (пропущено повреждённых записей: ${snapshot.skippedCount})` : '';
      setMsg({
        kind: 'ok',
        text: `Восстановлено: ${snapshot.games.length} партий${snapshot.opponents?.length ? `, ${snapshot.opponents.length} досье` : ''}${snapshot.srsCards?.length ? `, ${snapshot.srsCards.length} SRS` : ''}${skippedNote}`,
      });
    } catch (err) {
      setMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Ошибка чтения или восстановления JSON-файла.',
      });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 p-4 lg:p-6">
      <div className="cf-card space-y-4 p-5">
        <h2 className="text-base font-semibold">Оформление и доска</h2>

        <div>
          <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Цветовая схема</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(
              [
                { id: 'dark', label: 'Тёмная студия', icon: Moon },
                { id: 'light', label: 'Светлая бумага', icon: Sun },
                {
                  id: 'system',
                  label: `Системная (${systemIsDark ? 'тёмная' : 'светлая'})`,
                  icon: Monitor,
                },
              ] as Array<{ id: ThemePreference; label: string; icon: React.FC<{ className?: string }> }>
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => onChangePrefs({ ...prefs, theme: id })}
                className={`cf-btn py-2.5 text-xs ${prefs.theme === id ? 'cf-chip-active' : ''}`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Палитра доски</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(
              [
                { id: 'walnut', label: 'Орех (студия)', light: '#e5d2b5', dark: '#a67c52' },
                { id: 'slate', label: 'Сланец', light: '#d7dfe8', dark: '#6b819b' },
                { id: 'emerald', label: 'Турнирный изумруд', light: '#e8e9d5', dark: '#6f9468' },
              ] as Array<{ id: BoardThemeId; label: string; light: string; dark: string }>
            ).map((b) => (
              <button
                key={b.id}
                type="button"
                onClick={() => onChangePrefs({ ...prefs, boardTheme: b.id })}
                className={`cf-btn justify-start gap-2.5 py-2.5 text-xs ${prefs.boardTheme === b.id ? 'cf-chip-active' : ''}`}
              >
                <span className="grid h-5 w-5 shrink-0 grid-cols-2 overflow-hidden rounded border border-black/30">
                  <span style={{ background: b.light }} />
                  <span style={{ background: b.dark }} />
                  <span style={{ background: b.dark }} />
                  <span style={{ background: b.light }} />
                </span>
                {b.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="mb-2 text-xs font-medium text-[var(--text-secondary)]">Нотация ходов</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(
              [
                { id: 'figurine', label: 'Фигурная (♘f3)' },
                { id: 'ru', label: 'Русская (Кf3)' },
                { id: 'en', label: 'Английская (Nf3)' },
              ] as Array<{ id: NotationMode; label: string }>
            ).map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => onChangePrefs({ ...prefs, notation: n.id })}
                className={`font-chess cf-btn py-2 text-xs ${prefs.notation === n.id ? 'cf-chip-active' : ''}`}
              >
                {n.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="cf-card space-y-4 p-5">
        <h2 className="text-base font-semibold">Движок Stockfish 19 и уровень</h2>

        <div>
          <div className="mb-1 flex items-center justify-between gap-2 text-xs">
            <span className="text-[var(--text-secondary)]">Целевой рейтинг (калибровка задач и ИИ)</span>
            <span className="shrink-0 whitespace-nowrap font-mono font-bold text-[var(--accent-primary)]">{prefs.targetElo} Elo</span>
          </div>
          <input
            type="range"
            min={800}
            max={2200}
            step={50}
            value={prefs.targetElo}
            onChange={(e) => onChangePrefs({ ...prefs, targetElo: Number(e.target.value) })}
            className="w-full accent-[var(--accent-primary)]"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-1 flex justify-between text-xs">
              <span className="text-[var(--text-secondary)]">Глубина живого анализа</span>
              <span className="font-mono font-bold">d{prefs.engineDepth}</span>
            </div>
            <input
              type="range"
              min={10}
              max={20}
              step={1}
              value={prefs.engineDepth}
              onChange={(e) => onChangePrefs({ ...prefs, engineDepth: Number(e.target.value) })}
              className="w-full accent-[var(--accent-primary)]"
            />
          </div>

          <div>
            <div className="mb-1 flex justify-between text-xs">
              <span className="text-[var(--text-secondary)]">Линии MultiPV</span>
              <span className="font-mono font-bold">{prefs.engineMultiPv}</span>
            </div>
            <input
              type="range"
              min={1}
              max={5}
              step={1}
              value={prefs.engineMultiPv}
              onChange={(e) => onChangePrefs({ ...prefs, engineMultiPv: Number(e.target.value) })}
              className="w-full accent-[var(--accent-primary)]"
            />
          </div>
        </div>
      </div>

      {/* BYOK LLM COACH SETTINGS */}
      <div className="cf-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Bot className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
            <h2 className="text-base font-semibold">Опциональный BYOK ИИ-тренер (Gemini / OpenAI)</h2>
          </div>
          <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-muted)]">
            Только в браузере
          </span>
        </div>
        <p className="text-xs leading-relaxed text-[var(--text-muted)]">
          Без ключа приложение полностью автономно. Подключив свой API-ключ, вы сможете задавать свободные вопросы по любой позиции и получать текстовый план подготовки к сопернику — LLM получает только проверенные факты Stockfish 19 без галлюцинаций.
        </p>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            onClick={() =>
              setLlmCfg((c) => ({
                ...c,
                provider: 'gemini',
                model: c.provider === 'gemini' ? c.model : 'gemini-2.5-flash',
              }))
            }
            className={`cf-btn py-2 text-xs ${llmCfg.provider === 'gemini' ? 'cf-chip-active' : ''}`}
          >
            Google Gemini API
          </button>
          <button
            type="button"
            onClick={() =>
              setLlmCfg((c) => ({
                ...c,
                provider: 'openai',
                model: c.provider === 'openai' ? c.model : 'gpt-4o-mini',
              }))
            }
            className={`cf-btn py-2 text-xs ${llmCfg.provider === 'openai' ? 'cf-chip-active' : ''}`}
          >
            OpenAI / OpenRouter / Ollama
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              API-ключ (BYOK)
            </label>
            <input
              type="password"
              value={llmCfg.apiKey}
              onChange={(e) => setLlmCfg((c) => ({ ...c, apiKey: e.target.value }))}
              placeholder={llmCfg.provider === 'gemini' ? 'AIza...' : 'sk-...'}
              autoComplete="off"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs outline-none focus:border-[var(--accent-primary)]"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              Модель
            </label>
            <input
              type="text"
              value={llmCfg.model}
              onChange={(e) => setLlmCfg((c) => ({ ...c, model: e.target.value }))}
              placeholder={llmCfg.provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini'}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs outline-none focus:border-[var(--accent-primary)]"
            />
          </div>
        </div>

        {llmCfg.provider === 'openai' && (
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              Base URL (OpenAI / OpenRouter / локальный Ollama)
            </label>
            <input
              type="url"
              value={llmCfg.baseUrl ?? 'https://api.openai.com/v1'}
              onChange={(e) => setLlmCfg((c) => ({ ...c, baseUrl: e.target.value }))}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs outline-none focus:border-[var(--accent-primary)]"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={handleSaveLlm} className="cf-btn cf-btn-primary text-xs">
            <KeyRound className="h-3.5 w-3.5" /> Сохранить настройки
          </button>
          <button
            type="button"
            disabled={llmTesting || !llmCfg.apiKey.trim()}
            onClick={handleTestLlm}
            className="cf-btn text-xs"
          >
            {llmTesting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Проверить соединение
          </button>
          {llmCfg.apiKey && (
            <button
              type="button"
              onClick={() => {
                clearLlmConfig();
                setLlmCfg((c) => ({ ...c, apiKey: '' }));
                setLlmStatus({ kind: 'ok', text: 'Ключ удалён из localStorage.' });
              }}
              className="cf-btn ml-auto text-xs text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" /> Удалить ключ
            </button>
          )}
        </div>

        {llmStatus && (
          <div
            className={`rounded-lg border p-2.5 text-xs ${
              llmStatus.kind === 'ok'
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                : 'border-red-500/35 bg-red-500/10 text-red-300'
            }`}
          >
            {llmStatus.text}
          </div>
        )}
      </div>

      {/* OFFLINE PWA & JSON BACKUPS */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <div className="cf-card flex flex-col justify-between gap-3 p-5">
          <div className="space-y-2">
            <h2 className="text-base font-semibold">Полный оффлайн-кэш (PWA)</h2>
            <p className="text-xs leading-relaxed text-[var(--text-muted)]">
              Предзагружает в локальный кэш браузера словарь ECO, 2 227 тактик, 48 этюдов, 24 урока, 18 дебютов, 6 легенд и Stockfish 19 WASM (~3,2 МБ).
            </p>
          </div>
          <div className="space-y-2">
            <button
              type="button"
              disabled={Boolean(cacheProgress)}
              onClick={handleWarmOfflineCache}
              className="cf-btn cf-btn-primary w-full text-xs"
            >
              {cacheProgress ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Загрузка {cacheProgress.done}/{cacheProgress.total}...
                </>
              ) : (
                <>
                  <HardDriveDownload className="h-4 w-4" /> Загрузить всю базу офлайн
                </>
              )}
            </button>
            {cacheDoneMsg && (
              <div className="flex items-start gap-1.5 text-xs text-emerald-400">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{cacheDoneMsg}</span>
              </div>
            )}
          </div>
        </div>

        <div className="cf-card flex flex-col justify-between gap-3 p-5">
          <div className="space-y-2">
            <h2 className="text-base font-semibold">Бэкап данных (IndexedDB → JSON)</h2>
            <p className="text-xs leading-relaxed text-[var(--text-muted)]">
              Переносите партии, досье, прогресс, карточки SRS и сеты Дятла между рабочим ПК, домом и телефоном. API-ключи в файл не включаются.
            </p>
          </div>
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={handleExportBackup} className="cf-btn cf-btn-primary flex-1 text-xs">
                <Download className="h-4 w-4" /> Скачать .json
              </button>
              <button type="button" onClick={() => fileRef.current?.click()} className="cf-btn flex-1 text-xs">
                <Upload className="h-4 w-4" /> Восстановить
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".json"
                className="hidden"
                onChange={(e) => handleImportBackup(e.target.files?.[0])}
              />
            </div>
            {msg && (
              <div className={`text-xs ${msg.kind === 'err' ? 'text-red-400' : 'text-[var(--accent-emerald)]'}`}>
                {msg.text}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
