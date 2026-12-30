import React, { Suspense, lazy, useEffect, useState } from 'react';
import {
  BookOpen,
  Crosshair,
  GraduationCap,
  LayoutDashboard,
  LineChart,
  Loader2,
  PenTool,
  Settings,
  Swords,
  Target,
  Upload,
  Wand2,
} from 'lucide-react';
import type { Color, GameRecord, NavSection, UserPreferences } from './types/chess';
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
import { applyBoardTheme, applyColorScheme } from './utils/theme';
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
  icon: React.FC<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Обзор', icon: LayoutDashboard },
  { id: 'analyze', label: 'Анализ', icon: LineChart },
  { id: 'scouting', label: 'Досье', icon: Target },
  { id: 'play', label: 'Против ИИ', icon: Swords },
  { id: 'tactics', label: 'Тактика', icon: Crosshair },
  { id: 'openings', label: 'Дебюты', icon: BookOpen },
  { id: 'studies', label: 'Этюды', icon: Wand2 },
  { id: 'lessons', label: 'Уроки', icon: GraduationCap },
  { id: 'editor', label: 'Редактор', icon: PenTool },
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

  const [sparringLaunch, setSparringLaunch] = useState<{
    profile: OpponentProfile;
    fen?: string;
    userColor?: Color;
  } | null>(null);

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
        setPrefs(loadedPrefs);
        applyColorScheme(loadedPrefs.theme);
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
        applyColorScheme(next);
        setPrefs((p) => ({ ...p, theme: next }));
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const updatePrefs = (next: UserPreferences) => {
    setPrefs(next);
    applyColorScheme(next.theme);
    applyBoardTheme(next.boardTheme);
    savePreferences(next);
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
    // Commit atomically to IndexedDB first; if transaction fails, UI state stays untouched
    await restoreBackupSnapshot(snapshot);
    setGames(snapshot.games);
    setActiveGameId(snapshot.games[0]?.id ?? null);
    if (snapshot.prefs) {
      setPrefs(snapshot.prefs);
      applyColorScheme(snapshot.prefs.theme);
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
    const order = ['figurine', 'ru', 'en'] as const;
    const idx = order.indexOf(prefs.notation);
    updatePrefs({ ...prefs, notation: order[(idx + 1) % order.length] });
  };

  const pageFallback = (
    <div className="flex flex-1 items-center justify-center gap-2 p-12 text-xs text-[var(--text-muted)]">
      <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" />
      Загрузка модуля...
    </div>
  );

  return (
    <div className="flex min-h-[100dvh] w-full flex-col overflow-x-clip bg-[var(--bg-primary)] text-[var(--text-primary)]">
      {/* Top Studio Header */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-3 backdrop-blur lg:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setSection('dashboard')}
            className="flex shrink-0 items-center gap-2 text-left"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-primary)] text-lg font-black text-[#121212] shadow-sm">
              ♞
            </span>
            <div className="leading-tight whitespace-nowrap">
              <div className="text-sm font-bold tracking-tight">ChessForge</div>
              <div className="hidden text-[10px] text-[var(--text-muted)] 2xl:block">
                Анализ · Скаутинг · Тренажёр
              </div>
            </div>
          </button>

          {/* Desktop Navigation Pills */}
          <nav className="ml-1 hidden items-center gap-0.5 xl:flex" aria-label="Основная">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                aria-current={section === id ? 'page' : undefined}
                onClick={() => setSection(id)}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  section === id
                    ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={cycleNotation}
            className="font-chess cf-btn shrink-0 whitespace-nowrap px-2.5 py-1.5 text-xs"
            title="Переключить нотацию (Фигурная / Русская / Английская)"
          >
            {prefs.notation === 'figurine' ? '♘f3' : prefs.notation === 'ru' ? 'Кf3' : 'Nf3'}
          </button>

          <button
            type="button"
            onClick={() => setSection('settings')}
            aria-current={section === 'settings' ? 'page' : undefined}
            className={`cf-btn shrink-0 p-1.5 ${section === 'settings' ? 'cf-chip-active' : ''}`}
            title="Настройки, BYOK ИИ-тренер и бэкапы"
            aria-label="Настройки"
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="cf-btn cf-btn-primary shrink-0 whitespace-nowrap px-3 py-1.5 text-xs"
          >
            <Upload className="h-3.5 w-3.5 shrink-0" />
            <span className="hidden sm:inline">Загрузить PGN</span>
          </button>
        </div>
      </header>

      {/* Compact Scrollable Nav for Mobile / Tablet */}
      <nav
        className="flex gap-1 overflow-x-auto overscroll-x-contain border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 xl:hidden"
        aria-label="Мобильная"
      >
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={section === id ? 'page' : undefined}
            onClick={() => setSection(id)}
            className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium ${
              section === id
                ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                : 'text-[var(--text-secondary)]'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </nav>

      {/* Main Content */}
      <main className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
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

      <ImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={handleImportedGames}
      />
    </div>
  );
};
