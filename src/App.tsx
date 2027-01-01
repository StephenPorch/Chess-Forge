import React, { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Crosshair,
  Flame,
  GraduationCap,
  Home,
  LayoutGrid,
  LineChart,
  Loader2,
  PenTool,
  Settings,
  Swords,
  Target,
  Upload,
  Wand2,
} from 'lucide-react';
import type { Color, GameRecord, NavSection, NotationMode, UiPaletteId, UserPreferences } from './types/chess';
import type { OpponentProfile } from './types/scouting';
import type { SrsCard, TrainingProfile, WoodpeckerSet } from './types/training';
import {
  DEFAULT_PREFERENCES,
  DEFAULT_TRAINING_PROFILE,
  deleteGame,
  deleteOpponent,
  deleteWoodpeckerSet,
  ensureSeedGames,
  listOpponents,
  listSrsCards,
  listWoodpeckerSets,
  loadPreferences,
  loadTrainingProfile,
  restoreBackupSnapshot,
  saveGame,
  saveGamesBulk,
  saveOpponent,
  savePreferences,
  saveSrsCard,
  saveTrainingProfile,
  saveWoodpeckerSet,
  type ValidatedBackupSnapshot,
} from './storage/db';
import { mergeGamesWithoutDuplicates } from './storage/externalImport';
import { extractBlunderPuzzlesFromGame } from './training/blunderConverter';
import {
  computeDailyStreak,
  recordDailyActivity,
  type DailyActivityKind,
} from './training/dailyQuest';
import { getDueCards } from './training/srs';
import {
  UI_PALETTES,
  applyBoardTheme,
  applyColorScheme,
  applyUiPalette,
  getUiPaletteMeta,
  isValidUiPalette,
  syncThemeColorMeta,
} from './utils/theme';
import { BottomSheet } from './components/BottomSheet';
import { ImportModal } from './components/ImportModal';
import { RouteErrorBoundary } from './components/RouteErrorBoundary';
import { DashboardPage } from './pages/DashboardPage';

// Route-level code splitting for slim initial JS chunks
const AnalyzePage = lazy(() =>
  import('./pages/AnalyzePage').then((m) => ({ default: m.AnalyzePage }))
);
const ScoutingPage = lazy(() =>
  import('./pages/ScoutingPage').then((m) => ({ default: m.ScoutingPage }))
);
const PlayPage = lazy(() => import('./pages/PlayPage').then((m) => ({ default: m.PlayPage })));
const TacticsPage = lazy(() =>
  import('./pages/TacticsPage').then((m) => ({ default: m.TacticsPage }))
);
const OpeningsPage = lazy(() =>
  import('./pages/OpeningsPage').then((m) => ({ default: m.OpeningsPage }))
);
const StudiesPage = lazy(() =>
  import('./pages/StudiesPage').then((m) => ({ default: m.StudiesPage }))
);
const LessonsPage = lazy(() =>
  import('./pages/LessonsPage').then((m) => ({ default: m.LessonsPage }))
);
const BoardEditorPage = lazy(() =>
  import('./pages/BoardEditorPage').then((m) => ({ default: m.BoardEditorPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  mobileTitle: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Сегодня', mobileTitle: 'ChessForge', icon: Home },
  { id: 'tactics', label: 'Тактика', mobileTitle: 'Тактика', icon: Crosshair },
  { id: 'play', label: 'Играть', mobileTitle: 'Против ИИ', icon: Swords },
  { id: 'analyze', label: 'Анализ', mobileTitle: 'Анализ PGN', icon: LineChart },
  { id: 'openings', label: 'Дебюты', mobileTitle: 'Дебюты SRS', icon: BookOpen },
  { id: 'studies', label: 'Этюды', mobileTitle: 'Этюды', icon: Wand2 },
  { id: 'lessons', label: 'Уроки', mobileTitle: 'Уроки', icon: GraduationCap },
  { id: 'scouting', label: 'Досье', mobileTitle: 'Досье', icon: Target },
  { id: 'editor', label: 'Редактор', mobileTitle: 'Редактор FEN', icon: PenTool },
];

const DOCK_PRIMARY: Array<{
  id: NavSection;
  label: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Сегодня', icon: Home },
  { id: 'tactics', label: 'Тактика', icon: Crosshair },
  { id: 'play', label: 'Играть', icon: Swords },
  { id: 'analyze', label: 'Анализ', icon: LineChart },
];

const MORE_SECTIONS = new Set<NavSection>([
  'openings',
  'studies',
  'lessons',
  'scouting',
  'editor',
  'settings',
]);

const NOTATION_OPTIONS: Array<{ id: NotationMode; label: string }> = [
  { id: 'figurine', label: '♘f3' },
  { id: 'ru', label: 'Кf3' },
  { id: 'en', label: 'Nf3' },
];

export const App: React.FC = () => {
  const [section, setSection] = useState<NavSection>('dashboard');
  const [prefs, setPrefs] = useState<UserPreferences>(DEFAULT_PREFERENCES);
  const [games, setGames] = useState<GameRecord[]>([]);
  const [opponents, setOpponents] = useState<OpponentProfile[]>([]);
  const [trainingProfile, setTrainingProfile] = useState<TrainingProfile>(DEFAULT_TRAINING_PROFILE);
  const [srsCards, setSrsCards] = useState<SrsCard[]>([]);
  const [woodpeckerSets, setWoodpeckerSets] = useState<WoodpeckerSet[]>([]);
  const [activeGameId, setActiveGameId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const [sparringLaunch, setSparringLaunch] = useState<{
    profile: OpponentProfile;
    fen?: string;
    userColor?: Color;
  } | null>(null);

  const activePalette: UiPaletteId = prefs.uiPalette ?? 'obsidian';

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [loadedPrefs, loadedGames, loadedOpps, loadedTrain, loadedSrs, loadedWp] =
          await Promise.all([
            loadPreferences(),
            ensureSeedGames(),
            listOpponents(),
            loadTrainingProfile(),
            listSrsCards(),
            listWoodpeckerSets(),
          ]);
        if (cancelled) return;
        const pal = loadedPrefs.uiPalette ?? 'obsidian';
        setPrefs(loadedPrefs);
        applyUiPalette(pal, loadedPrefs.theme);
        applyColorScheme(loadedPrefs.theme, pal);
        applyBoardTheme(loadedPrefs.boardTheme);
        setGames(loadedGames);
        setOpponents(loadedOpps);
        setTrainingProfile(loadedTrain);
        setSrsCards(loadedSrs);
        setWoodpeckerSets(loadedWp);
        if (loadedGames[0]) setActiveGameId(loadedGames[0].id);
      } catch {
        // Fallback safely to in-memory defaults if IndexedDB is blocked
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const navLabel =
      section === 'settings'
        ? 'Настройки'
        : NAV_ITEMS.find((n) => n.id === section)?.label ?? 'ChessForge';
    document.title = `${navLabel} | ChessForge`;
  }, [section]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'cf-color-scheme') {
        const val = e.newValue;
        const next = val === 'light' ? 'light' : val === 'light dark' ? 'system' : 'dark';
        setPrefs((p) => {
          applyColorScheme(next, p.uiPalette ?? 'obsidian');
          return { ...p, theme: next };
        });
      } else if (e.key === 'cf-ui-palette' && isValidUiPalette(e.newValue)) {
        const nextPal = e.newValue;
        setPrefs((p) => {
          applyUiPalette(nextPal, p.theme);
          return { ...p, uiPalette: nextPal };
        });
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // React to OS color-scheme changes when theme === 'system'
  useEffect(() => {
    if (prefs.theme !== 'system' || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => syncThemeColorMeta('system', activePalette);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [prefs.theme, activePalette]);

  const updatePrefs = (next: UserPreferences) => {
    const pal = next.uiPalette ?? 'obsidian';
    const normalized: UserPreferences = { ...next, uiPalette: pal };
    setPrefs(normalized);
    applyUiPalette(pal, normalized.theme);
    applyColorScheme(normalized.theme, pal);
    applyBoardTheme(normalized.boardTheme);
    savePreferences(normalized);
  };

  const quickSwitchPalette = (nextPalette: UiPaletteId) => {
    const prevMeta = getUiPaletteMeta(activePalette);
    const nextMeta = getUiPaletteMeta(nextPalette);
    // Automatically pair board theme if user kept the previous palette's paired board;
    // preserve independent custom board choice otherwise.
    const nextBoard =
      prefs.boardTheme === prevMeta.pairedBoard ? nextMeta.pairedBoard : prefs.boardTheme;
    updatePrefs({ ...prefs, uiPalette: nextPalette, boardTheme: nextBoard });
  };

  const updateOverlays = (patch: Partial<UserPreferences['overlays']>) => {
    updatePrefs({ ...prefs, overlays: { ...prefs.overlays, ...patch } });
  };

  const handleUpdateGame = (updated: GameRecord) => {
    setGames((prev) => prev.map((g) => (g.id === updated.id ? updated : g)));
    saveGame(updated);
  };

  const handleCreateGame = (game: GameRecord) => {
    setGames((prev) => [game, ...prev]);
    setActiveGameId(game.id);
    saveGame(game);
    setSection('analyze');
  };

  const handleSaveGamesBulk = (added: GameRecord[]) => {
    const { added: uniqueAdded } = mergeGamesWithoutDuplicates(games, added);
    setGames((prev) => mergeGamesWithoutDuplicates(prev, added).merged);
    if (uniqueAdded.length > 0) saveGamesBulk(uniqueAdded);
  };

  const handleImportedGames = (imported: GameRecord[]) => {
    handleSaveGamesBulk(imported);
    if (imported[0]) setActiveGameId(imported[0].id);
    if (section !== 'scouting') setSection('analyze');
  };

  const handleDeleteGame = (id: string) => {
    const nextGames = games.filter((g) => g.id !== id);
    setGames(nextGames);
    if (activeGameId === id) {
      setActiveGameId(nextGames[0]?.id ?? null);
    }
    deleteGame(id);
  };

  const handleSaveOpponent = (profile: OpponentProfile) => {
    setOpponents((prev) => {
      const exists = prev.some((o) => o.id === profile.id);
      return exists ? prev.map((o) => (o.id === profile.id ? profile : o)) : [profile, ...prev];
    });
    saveOpponent(profile);
  };

  const handleDeleteOpponent = (id: string) => {
    setOpponents((prev) => prev.filter((o) => o.id !== id));
    deleteOpponent(id);
  };

  const handleUpdateTrainingProfile = (next: TrainingProfile) => {
    setTrainingProfile(next);
    saveTrainingProfile(next);
  };

  const handleRecordDailyActivity = (kind: DailyActivityKind) => {
    setTrainingProfile((prev) => {
      const updated = recordDailyActivity(prev, kind);
      saveTrainingProfile(updated);
      return updated;
    });
  };

  const handleSaveSrsCard = (card: SrsCard) => {
    setSrsCards((prev) => {
      const exists = prev.some((c) => c.id === card.id);
      return exists ? prev.map((c) => (c.id === card.id ? card : c)) : [...prev, card];
    });
    saveSrsCard(card);
  };

  const handleSaveWoodpecker = (set: WoodpeckerSet) => {
    setWoodpeckerSets((prev) => {
      const exists = prev.some((w) => w.id === set.id);
      return exists ? prev.map((w) => (w.id === set.id ? set : w)) : [set, ...prev];
    });
    saveWoodpeckerSet(set);
  };

  const handleDeleteWoodpecker = (id: string) => {
    setWoodpeckerSets((prev) => prev.filter((w) => w.id !== id));
    deleteWoodpeckerSet(id);
  };

  const handleExportBlundersToTactics = (game: GameRecord): number => {
    const extracted = extractBlunderPuzzlesFromGame(game);
    const existingIds = new Set(trainingProfile.customPuzzles.map((p) => p.id));
    const fresh = extracted.filter((p) => !existingIds.has(p.id));
    if (fresh.length === 0) return 0;
    handleUpdateTrainingProfile({
      ...trainingProfile,
      customPuzzles: [...fresh, ...trainingProfile.customPuzzles],
    });
    return fresh.length;
  };

  const handleStartSparring = (profile: OpponentProfile, initialFen?: string, userColor?: Color) => {
    setSparringLaunch({ profile, fen: initialFen, userColor });
    setSection('play');
  };

  const handleImportSnapshot = async (snapshot: ValidatedBackupSnapshot): Promise<void> => {
    await restoreBackupSnapshot(snapshot);
    setGames(snapshot.games);
    setActiveGameId(snapshot.games[0]?.id ?? null);
    if (snapshot.prefs) {
      const pal = snapshot.prefs.uiPalette ?? 'obsidian';
      setPrefs(snapshot.prefs);
      applyUiPalette(pal, snapshot.prefs.theme);
      applyColorScheme(snapshot.prefs.theme, pal);
      applyBoardTheme(snapshot.prefs.boardTheme);
    }
    if (snapshot.opponents !== undefined) {
      setOpponents(snapshot.opponents);
    }
    if (snapshot.trainingProfile) {
      setTrainingProfile(snapshot.trainingProfile);
    }
    if (snapshot.srsCards !== undefined) {
      setSrsCards(snapshot.srsCards);
    }
    if (snapshot.woodpeckerSets !== undefined) {
      setWoodpeckerSets(snapshot.woodpeckerSets);
    }
  };

  const cycleNotation = () => {
    const order: NotationMode[] = ['figurine', 'ru', 'en'];
    const idx = order.indexOf(prefs.notation);
    updatePrefs({ ...prefs, notation: order[(idx + 1) % order.length] });
  };

  const dueOpeningsCount = useMemo(() => getDueCards(srsCards, 'opening').length, [srsCards]);
  const mobileTitle =
    section === 'settings'
      ? 'Настройки'
      : NAV_ITEMS.find((n) => n.id === section)?.mobileTitle ?? 'ChessForge';

  const displayStreak = useMemo(
    () => computeDailyStreak(trainingProfile.dailyActivity),
    [trainingProfile.dailyActivity]
  );

  const navigateFromSheet = (target: NavSection) => {
    setSection(target);
    setMoreOpen(false);
  };

  const pageFallback = (
    <div className="flex flex-1 items-center justify-center gap-2 p-12 text-xs text-[var(--text-muted)]">
      <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
      Загрузка модуля...
    </div>
  );

  return (
    <div className="flex min-h-[100dvh] w-full flex-col overflow-x-clip bg-[var(--bg-primary)] text-[var(--text-primary)]">
      {/* Compact Mobile Topbar (< 1024px) */}
      <header
        className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--header-bg)] px-3 backdrop-blur-md lg:hidden"
        style={{
          paddingTop: 'env(safe-area-inset-top, 0px)',
          minHeight: 'calc(48px + env(safe-area-inset-top, 0px))',
        }}
      >
        <button
          type="button"
          onClick={() => setSection('dashboard')}
          className="flex min-w-0 items-center gap-2 py-1.5 text-left"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-primary)] text-base font-black text-[var(--accent-primary-ink)]">
            ♞
          </span>
          <span className="truncate text-[15px] font-bold tracking-tight">{mobileTitle}</span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSection('tactics')}
            className="cf-stat-chip cf-stat-chip-streak"
            title="Текущая серия"
            aria-label={`Серия ${displayStreak}`}
          >
            <Flame className="h-3.5 w-3.5 shrink-0 fill-current" />
            <span>{displayStreak}</span>
          </button>

          <button
            type="button"
            onClick={() => setSection('tactics')}
            className="cf-stat-chip"
            title="Тактический рейтинг"
            aria-label={`Тактический рейтинг ${trainingProfile.puzzleRating}`}
          >
            <span>{trainingProfile.puzzleRating}</span>
          </button>

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] active:scale-95"
            title="Загрузить PGN / Lichess / Chess.com"
            aria-label="Загрузить PGN"
          >
            <Upload className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Studio Desktop Header (>= 1024px) */}
      <header className="sticky top-0 z-30 hidden h-14 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--header-bg)] px-3 backdrop-blur-md lg:flex xl:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setSection('dashboard')}
            className="flex shrink-0 items-center gap-2 text-left"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-primary)] text-lg font-black text-[var(--accent-primary-ink)] shadow-sm">
              ♞
            </span>
            <span className="whitespace-nowrap text-sm font-bold tracking-tight">ChessForge</span>
          </button>

          <nav className="ml-1 flex items-center gap-0.5" aria-label="Основная">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-current={section === id ? 'page' : undefined}
                onClick={() => setSection(id)}
                className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-medium transition xl:gap-1.5 xl:px-2.5 ${
                  section === id
                    ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="hidden h-3.5 w-3.5 shrink-0 xl:block" />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSection('tactics')}
            className="cf-stat-chip cf-stat-chip-streak hidden xl:inline-flex"
            title="Текущая серия"
          >
            <Flame className="h-3.5 w-3.5 shrink-0 fill-current" />
            <span>{displayStreak}</span>
          </button>

          <button
            type="button"
            onClick={() => setSection('tactics')}
            className="cf-stat-chip hidden 2xl:inline-flex"
            title="Тактический рейтинг"
          >
            <span>{trainingProfile.puzzleRating}</span>
          </button>

          {/* Compact 1-click UI Palette Switcher */}
          <div
            className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
            role="group"
            aria-label="Палитра интерфейса"
          >
            {UI_PALETTES.map((pal) => {
              const selected = activePalette === pal.id;
              return (
                <button
                  key={pal.id}
                  type="button"
                  onClick={() => quickSwitchPalette(pal.id)}
                  aria-pressed={selected}
                  title={`Палитра: ${pal.name}`}
                  aria-label={`Палитра ${pal.name}`}
                  className={`flex h-6 w-6 items-center justify-center rounded-full transition ${
                    selected
                      ? 'bg-[var(--bg-elevated)] ring-1 ring-[var(--accent-primary)]'
                      : 'opacity-70 hover:opacity-100'
                  }`}
                >
                  <span
                    className="h-3 w-3 rounded-full"
                    style={{ backgroundColor: pal.darkAccent }}
                  />
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={cycleNotation}
            className="font-chess cf-btn cf-btn-compact shrink-0 whitespace-nowrap text-xs"
            title="Переключить нотацию (Фигурная / Русская / Английская)"
          >
            {prefs.notation === 'figurine' ? '♘f3' : prefs.notation === 'ru' ? 'Кf3' : 'Nf3'}
          </button>

          <button
            type="button"
            onClick={() => setSection('settings')}
            aria-current={section === 'settings' ? 'page' : undefined}
            className={`cf-btn cf-btn-compact shrink-0 px-2 ${section === 'settings' ? 'cf-chip-active' : ''}`}
            title="Настройки, палитры, BYOK ИИ-тренер и бэкапы"
            aria-label="Настройки"
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="cf-btn cf-btn-primary cf-btn-compact shrink-0 whitespace-nowrap px-3 text-xs"
          >
            <Upload className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden xl:inline">Загрузить PGN</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="cf-dock-spacer flex min-h-0 w-full min-w-0 flex-1 flex-col">
        {section === 'dashboard' && (
          <DashboardPage
            games={games}
            opponents={opponents}
            trainingProfile={trainingProfile}
            srsCards={srsCards}
            woodpeckerSets={woodpeckerSets}
            onNavigate={setSection}
            onSelectGame={setActiveGameId}
            onOpenImport={() => setImportOpen(true)}
          />
        )}

        <RouteErrorBoundary resetKey={section} onGoHome={() => setSection('dashboard')}>
          <Suspense fallback={pageFallback}>
            {section === 'analyze' && (
              <AnalyzePage
                games={games}
                activeGameId={activeGameId}
                prefs={prefs}
                onSelectGame={setActiveGameId}
                onUpdateGame={handleUpdateGame}
                onCreateGame={handleCreateGame}
                onDeleteGame={handleDeleteGame}
                onOpenImport={() => setImportOpen(true)}
                onUpdateOverlays={updateOverlays}
                onExportBlundersToTactics={handleExportBlundersToTactics}
                onRecordAnalysisXp={() => handleRecordDailyActivity('analyzed')}
                onOpenSettings={() => setSection('settings')}
              />
            )}

            {section === 'scouting' && (
              <ScoutingPage
                games={games}
                opponents={opponents}
                prefs={prefs}
                onSaveOpponent={handleSaveOpponent}
                onDeleteOpponent={handleDeleteOpponent}
                onSaveGamesBulk={handleSaveGamesBulk}
                onUpdateGame={handleUpdateGame}
                onOpenImport={() => setImportOpen(true)}
                onStartSparring={handleStartSparring}
                onOpenSettings={() => setSection('settings')}
              />
            )}

            {section === 'play' && (
              <PlayPage
                opponents={opponents}
                prefs={prefs}
                initialProfile={sparringLaunch?.profile}
                initialFen={sparringLaunch?.fen}
                initialUserColor={sparringLaunch?.userColor}
                onSaveAndAnalyzeGame={handleCreateGame}
                onRecordSparringXp={() => handleRecordDailyActivity('analyzed')}
                onGoScouting={() => setSection('scouting')}
              />
            )}

            {section === 'tactics' && (
              <TacticsPage
                prefs={prefs}
                trainingProfile={trainingProfile}
                srsCards={srsCards}
                woodpeckerSets={woodpeckerSets}
                onUpdateProfile={handleUpdateTrainingProfile}
                onSaveSrsCard={handleSaveSrsCard}
                onSaveWoodpecker={handleSaveWoodpecker}
                onDeleteWoodpecker={handleDeleteWoodpecker}
                onOpenInAnalyzer={handleCreateGame}
              />
            )}

            {section === 'openings' && (
              <OpeningsPage
                prefs={prefs}
                trainingProfile={trainingProfile}
                srsCards={srsCards}
                onSaveSrsCard={handleSaveSrsCard}
                onUpdateProfile={handleUpdateTrainingProfile}
              />
            )}

            {section === 'studies' && (
              <StudiesPage
                prefs={prefs}
                trainingProfile={trainingProfile}
                onUpdateProfile={handleUpdateTrainingProfile}
                onOpenInAnalyzer={handleCreateGame}
              />
            )}

            {section === 'lessons' && (
              <LessonsPage
                prefs={prefs}
                trainingProfile={trainingProfile}
                onUpdateProfile={handleUpdateTrainingProfile}
              />
            )}

            {section === 'editor' && (
              <BoardEditorPage prefs={prefs} onOpenInAnalyzer={handleCreateGame} />
            )}

            {section === 'settings' && (
              <SettingsPage
                prefs={prefs}
                games={games}
                opponents={opponents}
                trainingProfile={trainingProfile}
                srsCards={srsCards}
                woodpeckerSets={woodpeckerSets}
                onChangePrefs={updatePrefs}
                onImportSnapshot={handleImportSnapshot}
              />
            )}
          </Suspense>
        </RouteErrorBoundary>
      </main>

      {/* Mobile Floating Capsule Bottom Dock (< 1024px) */}
      <nav className="cf-dock grid grid-cols-5 gap-1 lg:hidden" aria-label="Нижняя навигация">
        {DOCK_PRIMARY.map(({ id, label, icon: Icon }) => {
          const isActive = section === id && !moreOpen;
          return (
            <button
              key={id}
              type="button"
              aria-current={section === id ? 'page' : undefined}
              onClick={() => {
                setMoreOpen(false);
                setSection(id);
              }}
              className={`cf-dock-tab ${isActive ? 'active' : ''}`}
            >
              <Icon className="h-[19px] w-[19px] shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          );
        })}

        <button
          type="button"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
          className={`cf-dock-tab ${moreOpen || MORE_SECTIONS.has(section) ? 'active' : ''}`}
        >
          <LayoutGrid className="h-[19px] w-[19px] shrink-0" />
          <span>Ещё</span>
        </button>
      </nav>

      {/* Bottom Sheet "Ещё" */}
      <BottomSheet open={moreOpen} title="Все разделы ChessForge" onClose={() => setMoreOpen(false)}>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                {
                  id: 'openings',
                  label: 'Дебюты SRS',
                  meta: dueOpeningsCount > 0 ? `${dueOpeningsCount} повтор` : '18 линий',
                  icon: BookOpen,
                  highlight: dueOpeningsCount > 0,
                },
                {
                  id: 'studies',
                  label: 'Этюды',
                  meta: `${trainingProfile.completedStudyIds.length}/48`,
                  icon: Wand2,
                },
                {
                  id: 'lessons',
                  label: 'Уроки',
                  meta: `${trainingProfile.completedLessonIds.length}/24`,
                  icon: GraduationCap,
                },
                {
                  id: 'scouting',
                  label: 'Досье',
                  meta: `${opponents.filter((o) => !o.isLegend).length + 6} проф.`,
                  icon: Target,
                },
                {
                  id: 'editor',
                  label: 'Редактор',
                  meta: 'FEN',
                  icon: PenTool,
                },
                {
                  id: 'settings',
                  label: 'Настройки',
                  meta: 'Бэкап и ИИ',
                  icon: Settings,
                },
              ] as Array<{
                id: NavSection;
                label: string;
                meta: string;
                icon: React.FC<{ className?: string }>;
                highlight?: boolean;
              }>
            ).map(({ id, label, meta, icon: Icon, highlight }) => {
              const active = section === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => navigateFromSheet(id)}
                  className={`flex min-h-[54px] items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)] active:bg-[var(--bg-hover)]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold leading-tight">
                      {label}
                    </span>
                    <span
                      className={`mt-0.5 block font-mono text-[11px] tabular-nums ${
                        highlight && !active
                          ? 'text-[var(--accent-primary)]'
                          : active
                            ? 'opacity-85'
                            : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {meta}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
            <div>
              <div className="mb-2 text-xs font-semibold text-[var(--text-muted)]">
                Палитра интерфейса
              </div>
              <div className="grid grid-cols-3 gap-2">
                {UI_PALETTES.map((pal) => {
                  const selected = activePalette === pal.id;
                  return (
                    <button
                      key={pal.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => quickSwitchPalette(pal.id)}
                      className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-2 text-xs font-semibold transition ${
                        selected
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      }`}
                    >
                      <span
                        className="h-3 w-3 shrink-0 rounded-full"
                        style={{ backgroundColor: pal.darkAccent }}
                      />
                      <span className="truncate">{pal.id === 'obsidian' ? 'Obsidian' : pal.id === 'arena' ? 'Arena' : 'Pulse'}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="mb-2 text-xs font-semibold text-[var(--text-muted)]">
                Нотация ходов
              </div>
              <div className="grid grid-cols-3 gap-2">
                {NOTATION_OPTIONS.map((opt) => {
                  const selected = prefs.notation === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => updatePrefs({ ...prefs, notation: opt.id })}
                      className={`font-chess flex min-h-[44px] items-center justify-center rounded-xl border text-xs font-semibold transition ${
                        selected
                          ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </BottomSheet>

      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={handleImportedGames}
      />
    </div>
  );
};
