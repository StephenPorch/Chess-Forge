import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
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
import type {
  BoardThemeId,
  GameRecord,
  NotationMode,
  ThemePreference,
  UiPaletteId,
  UserPreferences,
} from '../types/chess';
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
import { UI_PALETTES } from '../utils/theme';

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

const BOARD_OPTIONS: Array<{ id: BoardThemeId; label: string; light: string; dark: string }> = [
  { id: 'walnut', label: 'Орех', light: '#E2CFB0', dark: '#9C7248' },
  { id: 'emerald', label: 'Изумруд', light: '#E7E9D2', dark: '#739552' },
  { id: 'slate', label: 'Сланец', light: '#D9E2EC', dark: '#5F7A97' },
];

const BOARD_LABEL: Record<BoardThemeId, string> = {
  walnut: 'Орех',
  emerald: 'Изумруд',
  slate: 'Сланец',
};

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
  const engineSectionRef = useRef<HTMLElement>(null);
  const llmAbortRef = useRef<AbortController | null>(null);
  const cacheAbortRef = useRef<AbortController | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [pairBoardWithPalette, setPairBoardWithPalette] = useState(true);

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

  const activePalette: UiPaletteId = prefs.uiPalette ?? 'obsidian';

  const systemIsDark =
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;

  const handleSelectPalette = (palId: UiPaletteId, pairedBoard: BoardThemeId) => {
    onChangePrefs({
      ...prefs,
      uiPalette: palId,
      boardTheme: pairBoardWithPalette ? pairedBoard : prefs.boardTheme,
    });
  };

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
            ? `Готово к работе без интернета: кэшировано ${okCount}/${uniqueAssets.length} модулей (разделы приложения, ECO, тактики, этюды, уроки, легенды и Stockfish 19 WASM).`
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
    <div className="mx-auto w-full max-w-4xl space-y-4 px-3 py-2.5 sm:space-y-5 sm:px-4 sm:py-4 lg:px-6 lg:py-6">
      <div className="cf-mobile-stage flex flex-col gap-2 lg:block">
        <section className="cf-card space-y-3 p-3.5 sm:space-y-5 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="font-display text-lg font-semibold tracking-tight sm:text-xl">Оформление и доска</h1>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={pairBoardWithPalette}
                onChange={(e) => setPairBoardWithPalette(e.target.checked)}
                className="h-4 w-4 rounded"
              />
              <span>Парная доска</span>
            </label>
          </div>

          {/* 3 Switchable UI Palettes */}
          <div>
            <div className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)] sm:mb-2">
              Палитра интерфейса
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3 sm:gap-2.5">
              {UI_PALETTES.map((pal) => {
                const selected = activePalette === pal.id;
                return (
                  <button
                    key={pal.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => handleSelectPalette(pal.id, pal.pairedBoard)}
                    className={`flex flex-col gap-1.5 rounded-2xl p-2 text-left transition sm:gap-2.5 sm:p-3 ${
                      selected
                        ? 'bg-[var(--accent-primary-soft)] ring-2 ring-[var(--accent-primary)]'
                        : 'bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {/* Miniature palette preview */}
                    <div
                      className="flex h-7 w-full items-center justify-between rounded-lg px-2.5 sm:h-11 sm:rounded-xl sm:px-3"
                      style={{ backgroundColor: pal.darkBg }}
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className="h-3.5 w-3.5 rounded sm:h-5 sm:w-5 sm:rounded-md"
                          style={{ backgroundColor: pal.darkSurface }}
                        />
                        <span
                          className="h-2 w-10 rounded-full sm:h-2.5"
                          style={{ backgroundColor: pal.darkAccent }}
                        />
                      </div>
                      <span
                        className="h-3.5 w-3.5 rounded-full border border-black/20 sm:h-5 sm:w-5"
                        style={{ backgroundColor: pal.lightBg }}
                        title="Светлый режим"
                      />
                    </div>

                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`text-sm font-bold leading-tight ${
                              pal.id === 'obsidian' ? 'font-serif' : ''
                            }`}
                          >
                            {pal.name}
                          </span>
                          <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                            {BOARD_LABEL[pal.pairedBoard]}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-[11px] leading-snug text-[var(--text-muted)]">
                          {pal.subtitle}
                        </div>
                      </div>
                      {selected && (
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]">
                          <Check className="h-3 w-3 stroke-[3]" />
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Color Scheme */}
          <div>
            <div className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)] sm:mb-2">
              Режим освещения
            </div>
            <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
              {(
                [
                  { id: 'dark', label: 'Тёмная', title: 'Тёмная тема', icon: Moon },
                  { id: 'light', label: 'Светлая', title: 'Светлая тема', icon: Sun },
                  {
                    id: 'system',
                    label: 'Авто',
                    title: systemIsDark ? 'Авто по системе (сейчас тёмная)' : 'Авто по системе (сейчас светлая)',
                    icon: Monitor,
                  },
                ] as Array<{ id: ThemePreference; label: string; title: string; icon: React.FC<{ className?: string }> }>
              ).map(({ id, label, title, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  title={title}
                  aria-pressed={prefs.theme === id}
                  onClick={() => onChangePrefs({ ...prefs, theme: id })}
                  className={`cf-btn gap-1.5 px-2 text-xs ${prefs.theme === id ? 'cf-chip-active' : ''}`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Independent Board Theme */}
          <div>
            <div className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)] sm:mb-2">
              Пресет доски (независимо от палитры)
            </div>
            <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
              {BOARD_OPTIONS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={prefs.boardTheme === b.id}
                  onClick={() => onChangePrefs({ ...prefs, boardTheme: b.id })}
                  className={`cf-btn justify-center gap-1.5 px-2 text-xs sm:justify-start sm:gap-2.5 sm:px-3 ${prefs.boardTheme === b.id ? 'cf-chip-active' : ''}`}
                >
                  <span className="grid h-4 w-4 shrink-0 grid-cols-2 overflow-hidden rounded border border-black/25 sm:h-5 sm:w-5">
                    <span style={{ background: b.light }} />
                    <span style={{ background: b.dark }} />
                    <span style={{ background: b.dark }} />
                    <span style={{ background: b.light }} />
                  </span>
                  <span className="truncate">{b.label}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Notation */}
          <div>
            <div className="mb-1.5 text-xs font-semibold text-[var(--text-secondary)] sm:mb-2">
              Нотация ходов
            </div>
            <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
              {(
                [
                  { id: 'figurine', label: '♘f3 Фиг.', fullLabel: 'Фигурная ♘f3' },
                  { id: 'ru', label: 'Кf3 Рус.', fullLabel: 'Русская Кf3' },
                  { id: 'en', label: 'Nf3 Англ.', fullLabel: 'Английская Nf3' },
                ] as Array<{ id: NotationMode; label: string; fullLabel: string }>
              ).map((n) => (
                <button
                  key={n.id}
                  type="button"
                  title={n.fullLabel}
                  aria-pressed={prefs.notation === n.id}
                  onClick={() => onChangePrefs({ ...prefs, notation: n.id })}
                  className={`font-chess cf-btn px-2 text-xs ${prefs.notation === n.id ? 'cf-chip-active' : ''}`}
                >
                  <span className="truncate sm:hidden">{n.label}</span>
                  <span className="hidden truncate sm:inline">{n.fullLabel}</span>
                </button>
              ))}
            </div>
          </div>
        </section>

        <button
          type="button"
          onClick={() =>
            engineSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
          }
          className="mt-auto flex w-full items-center justify-center gap-1 pt-1 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)] lg:hidden"
        >
          <span>Stockfish 19, ИИ-тренер и бэкапы</span>
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>

      <section ref={engineSectionRef} className="cf-card scroll-mt-14 space-y-4 p-4 sm:p-5">
        <h2 className="text-base font-bold">Движок Stockfish 19 и уровень</h2>

        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
            <label htmlFor="cf-target-elo" className="text-[var(--text-secondary)]">
              Целевой рейтинг для задач и ИИ
            </label>
            <span className="cf-num shrink-0 font-mono font-bold text-[var(--accent-primary)]">
              {prefs.targetElo} Elo
            </span>
          </div>
          <input
            id="cf-target-elo"
            type="range"
            min={800}
            max={2200}
            step={50}
            value={prefs.targetElo}
            onChange={(e) => onChangePrefs({ ...prefs, targetElo: Number(e.target.value) })}
            className="w-full"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <div className="mb-1.5 flex justify-between text-xs">
              <label htmlFor="cf-engine-depth" className="text-[var(--text-secondary)]">
                Глубина живого анализа
              </label>
              <span className="cf-num font-mono font-bold">d{prefs.engineDepth}</span>
            </div>
            <input
              id="cf-engine-depth"
              type="range"
              min={10}
              max={20}
              step={1}
              value={prefs.engineDepth}
              onChange={(e) => onChangePrefs({ ...prefs, engineDepth: Number(e.target.value) })}
              className="w-full"
            />
          </div>

          <div>
            <div className="mb-1.5 flex justify-between text-xs">
              <label htmlFor="cf-engine-multipv" className="text-[var(--text-secondary)]">
                Линии MultiPV
              </label>
              <span className="cf-num font-mono font-bold">{prefs.engineMultiPv}</span>
            </div>
            <input
              id="cf-engine-multipv"
              type="range"
              min={1}
              max={5}
              step={1}
              value={prefs.engineMultiPv}
              onChange={(e) => onChangePrefs({ ...prefs, engineMultiPv: Number(e.target.value) })}
              className="w-full"
            />
          </div>
        </div>
      </section>

      {/* BYOK LLM COACH SETTINGS */}
      <section className="cf-card space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Bot className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
            <h2 className="text-base font-bold">BYOK ИИ-тренер (Gemini / OpenAI)</h2>
          </div>
          <span className="shrink-0 rounded-lg bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
            Хранится только в браузере
          </span>
        </div>
        <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
          Без ключа приложение полностью автономно. С вашим API-ключом ИИ-тренер объясняет позиции и планы по проверенным оценкам Stockfish 19.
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
            className={`cf-btn text-xs ${llmCfg.provider === 'gemini' ? 'cf-chip-active' : ''}`}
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
            className={`cf-btn text-xs ${llmCfg.provider === 'openai' ? 'cf-chip-active' : ''}`}
          >
            OpenAI / OpenRouter / Ollama
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="cf-llm-key"
              className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
            >
              API-ключ
            </label>
            <input
              id="cf-llm-key"
              type="password"
              value={llmCfg.apiKey}
              onChange={(e) => setLlmCfg((c) => ({ ...c, apiKey: e.target.value }))}
              placeholder={llmCfg.provider === 'gemini' ? 'AIza...' : 'sk-...'}
              autoComplete="off"
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs outline-none focus:border-[var(--accent-primary)] lg:min-h-[38px]"
            />
          </div>
          <div>
            <label
              htmlFor="cf-llm-model"
              className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
            >
              Модель
            </label>
            <input
              id="cf-llm-model"
              type="text"
              value={llmCfg.model}
              onChange={(e) => setLlmCfg((c) => ({ ...c, model: e.target.value }))}
              placeholder={llmCfg.provider === 'gemini' ? 'gemini-2.5-flash' : 'gpt-4o-mini'}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs outline-none focus:border-[var(--accent-primary)] lg:min-h-[38px]"
            />
          </div>
        </div>

        {llmCfg.provider === 'openai' && (
          <div>
            <label
              htmlFor="cf-llm-base"
              className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
            >
              Base URL
            </label>
            <input
              id="cf-llm-base"
              type="url"
              value={llmCfg.baseUrl ?? 'https://api.openai.com/v1'}
              onChange={(e) => setLlmCfg((c) => ({ ...c, baseUrl: e.target.value }))}
              className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 font-mono text-xs outline-none focus:border-[var(--accent-primary)] lg:min-h-[38px]"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={handleSaveLlm} className="cf-btn text-xs">
            <KeyRound className="h-3.5 w-3.5" /> Сохранить ключ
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
              className="cf-btn ml-auto text-xs text-[var(--text-secondary)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> Удалить ключ
            </button>
          )}
        </div>

        {llmStatus && (
          <div
            className={`rounded-xl border p-3 text-xs ${
              llmStatus.kind === 'ok'
                ? 'border-[var(--accent-emerald)] bg-[var(--accent-emerald-soft)] text-[var(--accent-emerald)]'
                : 'border-[var(--accent-crimson)] bg-[var(--accent-crimson-soft)] text-[var(--accent-crimson)]'
            }`}
          >
            {llmStatus.text}
          </div>
        )}
      </section>

      {/* OFFLINE PWA & JSON BACKUPS */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className="cf-card flex flex-col justify-between gap-3 p-4 sm:p-5">
          <div className="space-y-1.5">
            <h2 className="text-base font-bold">Полный оффлайн-кэш (PWA)</h2>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              Предзагружает словарь ECO, тактики, этюды, уроки, дебюты, легенд и Stockfish 19 WASM (~3,2 МБ) для работы без интернета.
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
                  <span className="cf-num">
                    Загрузка {cacheProgress.done}/{cacheProgress.total}...
                  </span>
                </>
              ) : (
                <>
                  <HardDriveDownload className="h-4 w-4" /> Загрузить базу офлайн
                </>
              )}
            </button>
            {cacheDoneMsg && (
              <div className="flex items-start gap-1.5 text-xs text-[var(--accent-emerald)]">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{cacheDoneMsg}</span>
              </div>
            )}
          </div>
        </section>

        <section className="cf-card flex flex-col justify-between gap-3 p-4 sm:p-5">
          <div className="space-y-1.5">
            <h2 className="text-base font-bold">Бэкап данных (JSON)</h2>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              Экспорт и перенос партий, досье, прогресса, SRS и сетов Дятла между устройствами. API-ключи в файл не попадают.
            </p>
          </div>
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={handleExportBackup} className="cf-btn text-xs">
                <Download className="h-4 w-4" /> Скачать .json
              </button>
              <button type="button" onClick={() => fileRef.current?.click()} className="cf-btn text-xs">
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
              <div
                className={`text-xs ${
                  msg.kind === 'err' ? 'text-[var(--accent-crimson)]' : 'text-[var(--accent-emerald)]'
                }`}
              >
                {msg.text}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
