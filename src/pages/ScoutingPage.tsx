import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chess } from 'chess.js';
import {
  AlertTriangle,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Crosshair,
  Globe,
  Lightbulb,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Square as SquareIcon,
  Swords,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  UserCheck,
} from 'lucide-react';
import type { BoardArrow, Color, GameRecord, PieceSymbol, Square, UserPreferences } from '../types/chess';
import type {
  ExternalAccountBinding,
  OpeningLineSummary,
  OpponentProfile,
  OpponentPuzzle,
} from '../types/scouting';
import { detectGameEco, loadEcoDictionary } from '../chess/eco';
import { parseMultiPgn } from '../chess/pgnParser';
import {
  buildOpponentProfile,
  deepScanOpponentGames,
  extractPlayerCandidates,
} from '../engine/styleProfiler';
import { trimOpeningLineToEco } from '../engine/antiOpening';
import {
  importExternalGames,
  mergeGamesWithoutDuplicates,
  normalizeExternalUsername,
} from '../storage/externalImport';
import { loadLegendPresets, type LegendBundleItem } from '../storage/legendsLoader';
import { formatSan } from '../utils/notation';
import { playChessSound } from '../utils/sound';
import { useHangingCheck } from '../utils/useHangingCheck';
import { AntiOpeningDrill } from '../components/AntiOpeningDrill';
import { BottomSheet } from '../components/BottomSheet';
import { InteractiveBoard } from '../components/InteractiveBoard';
import { LlmCoachPanel } from '../components/LlmCoachPanel';
import { ModalDialog } from '../components/ModalDialog';
import { RadarChart } from '../components/RadarChart';
import { buildGroundedScoutingPrompt } from '../engine/llmCoach';

interface ScoutingPageProps {
  games: GameRecord[];
  opponents: OpponentProfile[];
  prefs: UserPreferences;
  onSaveOpponent: (p: OpponentProfile) => void;
  onDeleteOpponent: (id: string) => void;
  onSaveGamesBulk: (games: GameRecord[]) => void;
  onUpdateGame: (game: GameRecord) => void;
  onOpenImport: () => void;
  onStartSparring: (profile: OpponentProfile, initialFen?: string, userColor?: Color) => void;
  onOpenSettings?: () => void;
}

type DossierTab = 'overview' | 'openings' | 'puzzles';

const DNA_LABELS: Array<{ key: keyof OpponentProfile['styleDna']; label: string; desc: string }> = [
  { key: 'aggression', label: 'Агрессия', desc: 'Шахи, атаки короля, штурм фланга' },
  { key: 'tacticalRisk', label: 'Такт. риск', desc: 'Жертвы, разносторонние рокировки' },
  { key: 'trades', label: 'Размены', desc: 'Упрощения и ранний размен ферзей' },
  { key: 'positional', label: 'Позиция', desc: 'Центр, структура и профилактика' },
  { key: 'repertoireWidth', label: 'Репертуар', desc: 'Разнообразие дебютных схем' },
  { key: 'endgameStability', label: 'Эндшпиль', desc: 'Точность и реализация окончаний' },
];

export const ScoutingPage: React.FC<ScoutingPageProps> = ({
  games,
  opponents,
  prefs,
  onSaveOpponent,
  onDeleteOpponent,
  onSaveGamesBulk,
  onUpdateGame,
  onOpenImport,
  onStartSparring,
  onOpenSettings,
}) => {
  const [legends, setLegends] = useState<LegendBundleItem[]>([]);
  const [ecoReady, setEcoReady] = useState(false);
  const [selectedId, setSelectedId] = useState<string>('legend_tal');
  const [activeTab, setActiveTab] = useState<DossierTab>('overview');
  const [openingColor, setOpeningColor] = useState<Color>('w');
  const [activeDrillLine, setActiveDrillLine] = useState<OpeningLineSummary | null>(null);
  const [llmBriefOpen, setLlmBriefOpen] = useState(false);
  const [rosterSheetOpen, setRosterSheetOpen] = useState(false);
  const tabContentRef = useRef<HTMLDivElement>(null);

  // Create dossier modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [createTab, setCreateTab] = useState<'online' | 'library'>('online');
  const [extPlatform, setExtPlatform] = useState<'chesscom' | 'lichess'>('chesscom');
  const [extUsername, setExtUsername] = useState('');
  const [extMaxGames, setExtMaxGames] = useState(40);
  const [extPerfType, setExtPerfType] = useState('blitz,rapid,classical');
  const [extBusyText, setExtBusyText] = useState<string | null>(null);
  const [newPlayerName, setNewPlayerName] = useState('');
  const [newIsSelf, setNewIsSelf] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Sync linked external profile state
  const [syncingProfileId, setSyncingProfileId] = useState<string | null>(null);
  const [syncStatusText, setSyncStatusText] = useState<string | null>(null);
  const [syncBanner, setSyncBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const externalAbortRef = useRef<AbortController | null>(null);

  // Deep scan progress state
  const [scanProgress, setScanProgress] = useState<{
    gameIndex: number;
    totalGames: number;
    gameTitle: string;
    pct: number;
  } | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);

  // Interactive opponent puzzle state
  const [puzzleIdx, setPuzzleIdx] = useState(0);
  const [puzzleFen, setPuzzleFen] = useState<string | null>(null);
  const [puzzleState, setPuzzleState] = useState<'solving' | 'solved' | 'wrong'>('solving');
  const [puzzleHintShown, setPuzzleHintShown] = useState(false);
  const [solvedPuzzleIds, setSolvedPuzzleIds] = useState<Set<string>>(new Set());
  const puzzleHangingCheck = useHangingCheck(puzzleFen ?? '');

  useEffect(() => {
    let cancelled = false;
    loadEcoDictionary().then(() => {
      if (!cancelled) setEcoReady(true);
    });
    loadLegendPresets().then((list) => {
      if (!cancelled) setLegends(list);
    });
    return () => {
      cancelled = true;
      scanAbortRef.current?.abort();
      externalAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!createOpen && extBusyText) {
      externalAbortRef.current?.abort();
      externalAbortRef.current = null;
      setExtBusyText(null);
    }
  }, [createOpen, extBusyText]);

  // Merge user-saved profiles and legend presets (if user scanned a legend, saved version takes priority)
  const { customProfiles, legendProfiles } = useMemo(() => {
    const savedById = new Map(opponents.map((o) => [o.id, o]));
    const legList = legends.map((l) => savedById.get(l.profile.id) ?? l.profile);
    const legIds = new Set(legList.map((l) => l.id));
    const customList = opponents.filter((o) => !legIds.has(o.id));
    return { customProfiles: customList, legendProfiles: legList };
  }, [opponents, legends]);

  const allProfiles = useMemo(
    () => [...customProfiles, ...legendProfiles],
    [customProfiles, legendProfiles]
  );

  const activeProfile = useMemo(
    () => allProfiles.find((p) => p.id === selectedId) ?? allProfiles[0] ?? null,
    [allProfiles, selectedId]
  );

  const playerCandidates = useMemo(() => extractPlayerCandidates(games), [games]);

  // Reset sub-states when switching profile
  useEffect(() => {
    setActiveDrillLine(null);
    setSyncBanner(null);
    setPuzzleIdx(0);
    setPuzzleState('solving');
    setPuzzleHintShown(false);
    setPuzzleFen(activeProfile?.puzzles[0]?.fen ?? null);
  }, [activeProfile?.id]);

  const activePuzzle: OpponentPuzzle | undefined = activeProfile?.puzzles[puzzleIdx];
  useEffect(() => {
    setPuzzleFen(activePuzzle?.fen ?? null);
    setPuzzleState('solving');
    setPuzzleHintShown(false);
  }, [activePuzzle?.id, activePuzzle?.fen]);

  const handleCreateProfile = (nameOverride?: string) => {
    setCreateError(null);
    const targetName = (nameOverride ?? newPlayerName).trim();
    if (!targetName) {
      setCreateError('Введите имя или ник игрока из загруженных партий.');
      return;
    }
    const profile = buildOpponentProfile(games, {
      name: newIsSelf ? `${targetName} (Моё досье)` : targetName,
      playerMatchName: targetName,
      isSelf: newIsSelf,
      avatarBadge: targetName.slice(0, 2).toUpperCase(),
      subtitle: newIsSelf ? 'Личное досье и разбор собственных ошибок' : 'Профиль соперника из библиотеки PGN',
    });
    if (profile.sourceGamesCount === 0) {
      setCreateError(`В библиотеке не найдено партий игрока «${targetName}». Сначала импортируйте PGN или партии с Lichess / Chess.com.`);
      return;
    }
    onSaveOpponent(profile);
    setSelectedId(profile.id);
    setCreateOpen(false);
    setNewPlayerName('');
    setNewIsSelf(false);
  };

  const handleCreateFromExternal = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setCreateError(null);
    const cleanUsername = normalizeExternalUsername(extUsername, extPlatform);
    if (!cleanUsername) {
      setCreateError('Введите ник или вставьте ссылку на профиль Chess.com / Lichess.');
      return;
    }

    externalAbortRef.current?.abort();
    const controller = new AbortController();
    externalAbortRef.current = controller;
    const platformLabel = extPlatform === 'chesscom' ? 'Chess.com' : 'Lichess';
    setExtBusyText(`Загружаю до ${extMaxGames} партий ${cleanUsername} с ${platformLabel}...`);

    try {
      const downloaded = await importExternalGames({
        platform: extPlatform,
        username: cleanUsername,
        maxGames: extMaxGames,
        perfType: extPerfType,
        signal: controller.signal,
        onProgress: (msg) => {
          if (!controller.signal.aborted) setExtBusyText(msg);
        },
      });
      if (controller.signal.aborted) return;

      setExtBusyText(`Определяю дебюты ECO и строю Style DNA (${downloaded.length} парт.)...`);
      await loadEcoDictionary();
      const enriched: GameRecord[] = [];
      for (const g of downloaded) {
        if (controller.signal.aborted) return;
        const eco = await detectGameEco(g.nodes, g.mainlineIds);
        enriched.push({ ...g, eco });
      }

      const { merged, added } = mergeGamesWithoutDuplicates(games, enriched);
      if (added.length > 0) {
        onSaveGamesBulk(added);
      }

      // Reuse existing linked profile ID if user re-imports the same account
      const existingProfile = customProfiles.find(
        (p) =>
          (p.externalSource?.platform === extPlatform &&
            p.externalSource.username.toLowerCase() === cleanUsername.toLowerCase()) ||
          p.playerMatchName.toLowerCase() === cleanUsername.toLowerCase()
      );

      const binding: ExternalAccountBinding = {
        platform: extPlatform,
        username: cleanUsername,
        perfType: extPerfType,
        maxGames: extMaxGames,
        lastSyncedAt: Date.now(),
      };

      const profile = buildOpponentProfile(merged, {
        id: existingProfile?.id,
        name: newIsSelf ? `${cleanUsername} (Мой профиль)` : cleanUsername,
        playerMatchName: cleanUsername,
        isSelf: newIsSelf,
        avatarBadge: cleanUsername.slice(0, 2).toUpperCase(),
        subtitle: newIsSelf
          ? `Мой аккаунт ${platformLabel} · разбор стиля и ошибок`
          : `Двойник игрока с ${platformLabel}`,
        externalSource: binding,
      });

      if (profile.sourceGamesCount === 0) {
        setCreateError(`Партии скачаны (${downloaded.length}), но ник «${cleanUsername}» не совпал с заголовками PGN.`);
        return;
      }

      onSaveOpponent(profile);
      setSelectedId(profile.id);
      setCreateOpen(false);
      setExtUsername('');
      setNewIsSelf(false);
      setSyncBanner({
        kind: 'ok',
        text: `Готово: загружено ${added.length} новых партий с ${platformLabel} (всего в профиле ${profile.sourceGamesCount}).`,
      });
      playChessSound('success', prefs.overlays.soundEnabled);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setCreateError(err instanceof Error ? err.message : `Не удалось загрузить партии с ${platformLabel}.`);
    } finally {
      if (externalAbortRef.current === controller) {
        externalAbortRef.current = null;
        setExtBusyText(null);
      }
    }
  };

  const handleSyncExternalProfile = async () => {
    if (!activeProfile?.externalSource) return;
    const src = activeProfile.externalSource;
    const platformLabel = src.platform === 'chesscom' ? 'Chess.com' : 'Lichess';

    externalAbortRef.current?.abort();
    const controller = new AbortController();
    externalAbortRef.current = controller;
    setSyncingProfileId(activeProfile.id);
    setSyncStatusText(`Подключаюсь к ${platformLabel}...`);
    setSyncBanner(null);

    try {
      const downloaded = await importExternalGames({
        platform: src.platform,
        username: src.username,
        maxGames: src.maxGames,
        perfType: src.perfType,
        signal: controller.signal,
        onProgress: (msg) => {
          if (!controller.signal.aborted) setSyncStatusText(msg);
        },
      });
      if (controller.signal.aborted) return;

      await loadEcoDictionary();
      const enriched: GameRecord[] = [];
      for (const g of downloaded) {
        if (controller.signal.aborted) return;
        const eco = await detectGameEco(g.nodes, g.mainlineIds);
        enriched.push({ ...g, eco });
      }

      const { merged, added } = mergeGamesWithoutDuplicates(games, enriched);
      if (added.length > 0) {
        onSaveGamesBulk(added);
      }

      const updatedProfile = buildOpponentProfile(merged, {
        id: activeProfile.id,
        name: activeProfile.name,
        playerMatchName: activeProfile.playerMatchName,
        subtitle: activeProfile.subtitle,
        isLegend: activeProfile.isLegend,
        isSelf: activeProfile.isSelf,
        avatarBadge: activeProfile.avatarBadge,
        eraOrRating: activeProfile.eraOrRating,
        externalSource: {
          ...src,
          lastSyncedAt: Date.now(),
        },
      });

      onSaveOpponent(updatedProfile);
      setSyncBanner({
        kind: 'ok',
        text:
          added.length > 0
            ? `Обновлено с ${platformLabel}: +${added.length} новых партий (всего в профиле ${updatedProfile.sourceGamesCount}).`
            : `Новых партий на ${platformLabel} нет — профиль актуален (${updatedProfile.sourceGamesCount} парт.).`,
      });
      playChessSound('success', prefs.overlays.soundEnabled);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setSyncBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : `Ошибка обновления с ${platformLabel}.`,
      });
    } finally {
      if (externalAbortRef.current === controller) {
        externalAbortRef.current = null;
        setSyncingProfileId(null);
        setSyncStatusText(null);
      }
    }
  };

  const handleDeepScan = async () => {
    if (!activeProfile) return;
    if (scanProgress) {
      scanAbortRef.current?.abort();
      setScanProgress(null);
      return;
    }

    // If this is a legend and its sample PGNs aren't in the user's game library yet, import them first!
    let workingGames = games;
    let workingProfile = activeProfile;
    const matchedCount = workingGames.filter((g) => workingProfile.gameIds.includes(g.id)).length;
    if (matchedCount === 0 && activeProfile.isLegend) {
      const bundle = legends.find((l) => l.profile.id === activeProfile.id);
      if (bundle && bundle.samplePgns.length > 0) {
        const parsedSamples = parseMultiPgn(bundle.samplePgns.join('\n\n'), 'legend');
        onSaveGamesBulk(parsedSamples);
        workingGames = [...parsedSamples, ...games];
        workingProfile = {
          ...activeProfile,
          gameIds: parsedSamples.map((g) => g.id),
        };
      }
    }

    const controller = new AbortController();
    scanAbortRef.current = controller;
    setScanProgress({ gameIndex: 1, totalGames: 1, gameTitle: 'Подготовка Stockfish 19...', pct: 2 });

    try {
      const { updatedProfile } = await deepScanOpponentGames(workingGames, workingProfile, {
        maxGames: 4,
        depth: 10,
        signal: controller.signal,
        onProgress: (p) => setScanProgress(p),
        onGameAnalyzed: (g) => onUpdateGame(g),
      });

      // For legends, preserve their rich 60-game opening book & Style DNA while enriching phaseStats + puzzles!
      const mergedProfile: OpponentProfile = activeProfile.isLegend
        ? {
            ...activeProfile,
            analyzedGamesCount: updatedProfile.analyzedGamesCount,
            phaseStats: updatedProfile.phaseStats,
            puzzles: updatedProfile.puzzles.length > 0 ? updatedProfile.puzzles : activeProfile.puzzles,
            weaknesses: updatedProfile.weaknesses.length > 0 ? updatedProfile.weaknesses : activeProfile.weaknesses,
            gameIds: updatedProfile.gameIds,
            updatedAt: Date.now(),
          }
        : updatedProfile;

      onSaveOpponent(mergedProfile);
      playChessSound('success', prefs.overlays.soundEnabled);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        console.error(err);
      }
    } finally {
      setScanProgress(null);
      scanAbortRef.current = null;
    }
  };

  const handlePuzzleMove = (from: Square, to: Square, promotion?: PieceSymbol) => {
    if (!activePuzzle || !puzzleFen || puzzleState === 'solved') return;
    const c = new Chess(puzzleFen);
    let mv = null;
    try {
      mv = c.move({ from, to, promotion });
    } catch {
      return;
    }
    if (!mv) return;
    const uci = `${mv.from}${mv.to}${mv.promotion ?? ''}`;
    if (uci === activePuzzle.bestMoveUci) {
      setPuzzleFen(c.fen());
      setPuzzleState('solved');
      setSolvedPuzzleIds((prev) => new Set(prev).add(activePuzzle.id));
      playChessSound('success', prefs.overlays.soundEnabled);
    } else {
      setPuzzleState('wrong');
      playChessSound('blunder', prefs.overlays.soundEnabled);
    }
  };

  const puzzleArrows = useMemo<BoardArrow[]>(() => {
    if (!activePuzzle) return [];
    const arr: BoardArrow[] = [];
    if (activePuzzle.opponentMoveFrom && activePuzzle.opponentMoveTo && puzzleState !== 'solved') {
      arr.push({
        from: activePuzzle.opponentMoveFrom,
        to: activePuzzle.opponentMoveTo,
        kind: 'opponent',
      });
    }
    if (puzzleHintShown && activePuzzle.bestMoveUci.length >= 4) {
      arr.push({
        from: activePuzzle.bestMoveUci.slice(0, 2) as Square,
        to: activePuzzle.bestMoveUci.slice(2, 4) as Square,
        kind: 'best',
      });
    }
    return arr;
  }, [activePuzzle, puzzleHintShown, puzzleState]);

  const openingsList = activeProfile
    ? openingColor === 'w'
      ? activeProfile.topOpeningsWhite
      : activeProfile.topOpeningsBlack
    : [];

  return (
    <div className="mx-auto grid min-h-0 w-full max-w-[1440px] flex-1 grid-cols-1 gap-4 px-2.5 py-2.5 sm:gap-5 sm:p-4 lg:grid-cols-[288px_minmax(0,1fr)] lg:p-6">
      {/* LEFT SIDEBAR (Desktop >= 1024px): Custom Profiles + 6 Legend Presets */}
      <aside className="cf-card hidden min-w-0 flex-col overflow-hidden lg:flex lg:max-h-[calc(100dvh-6.5rem)]">
        <div className="space-y-2.5 border-b border-[var(--border-subtle)] p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              База досье
            </span>
            <button
              type="button"
              onClick={onOpenImport}
              className="cf-btn cf-btn-ghost px-2 py-1 text-[11px]"
              title="Импортировать партии PGN или с Lichess / Chess.com"
            >
              <Upload className="h-3.5 w-3.5" /> PGN
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setCreateError(null);
              setCreateTab('online');
              setCreateOpen(true);
            }}
            className="cf-btn w-full py-2 text-xs"
          >
            <Plus className="h-4 w-4" /> Создать двойника / досье
          </button>
        </div>

        <div className="cf-scroll flex-1 space-y-4 p-3">
          {/* Custom Scouted Profiles */}
          {customProfiles.length > 0 && (
            <div className="space-y-1.5">
              <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Мои досье ({customProfiles.length})
              </div>
              {customProfiles.map((p) => {
                const active = activeProfile?.id === p.id;
                return (
                  <div
                    key={p.id}
                    className={`group flex items-center gap-1 rounded-xl border transition ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                        : 'border-transparent hover:bg-[var(--bg-elevated)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(p.id)}
                      className="flex min-w-0 flex-1 items-center gap-2.5 p-2.5 text-left"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-elevated)] font-mono text-xs font-bold text-[var(--accent-primary)]">
                        {p.avatarBadge ?? p.name.slice(0, 2).toUpperCase()}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold">{p.name}</div>
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                          {p.sourceGamesCount} парт. · ~{p.estimatedElo}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteOpponent(p.id)}
                      className="mr-1.5 rounded p-1 text-[var(--text-muted)] opacity-0 transition hover:bg-red-500/15 hover:text-red-400 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
                      aria-label={`Удалить досье ${p.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Legend Presets */}
          <div className="space-y-1.5">
            <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Легенды шахмат ({legendProfiles.length})
            </div>
            {legendProfiles.map((p) => {
              const active = activeProfile?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedId(p.id)}
                  className={`flex w-full items-center gap-2.5 rounded-xl border p-2.5 text-left transition ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-transparent hover:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold ${
                      active
                        ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--accent-primary)]'
                    }`}
                  >
                    {p.avatarBadge}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold">{p.name}</div>
                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                      {p.styleArchetype}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* MAIN SCOUTING CANVAS */}
      {activeProfile ? (
        <section className="min-w-0 space-y-4 lg:space-y-5">
          {/* Mobile First-Screen Stage: Compact Roster Switcher + Hero Card + 3 Tabs (0 clipped cards under dock) */}
          <div className="cf-mobile-stage flex flex-col space-y-2.5 lg:block lg:space-y-5">
            {/* Mobile Compact Roster Bar (< 1024px) */}
            <div className="flex items-center gap-1.5 lg:hidden">
              <button
                type="button"
                onClick={() => setRosterSheetOpen(true)}
                className="flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-left transition hover:border-[var(--border-strong)]"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-primary)] font-mono text-[11px] font-black text-[var(--accent-primary-ink)]">
                    {activeProfile.avatarBadge ?? activeProfile.name.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-xs font-bold leading-tight text-[var(--text-primary)]">
                      {activeProfile.name}
                    </span>
                    <span className="block truncate text-[10.5px] text-[var(--text-muted)]">
                      База досье ({allProfiles.length})
                    </span>
                  </span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreateError(null);
                  setCreateTab('online');
                  setCreateOpen(true);
                }}
                className="cf-btn shrink-0 gap-1 px-3 text-xs"
              >
                <Plus className="h-4 w-4 shrink-0" />
                <span>Новое</span>
              </button>
            </div>

            {/* Hero Header Card */}
            <div className="cf-card p-3.5 sm:p-5">
              <div className="flex flex-col gap-3.5 xl:flex-row xl:items-center xl:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-primary)] font-mono text-sm font-black text-[var(--accent-primary-ink)] shadow-md sm:h-12 sm:w-12 sm:text-base">
                    {activeProfile.avatarBadge ?? activeProfile.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                      <h1 className="font-display text-lg font-semibold leading-tight tracking-tight sm:text-xl">
                        {activeProfile.name}
                      </h1>
                      <span className="rounded-md bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-primary)]">
                        {activeProfile.styleArchetype}
                      </span>
                      <span className="cf-num rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        ~{activeProfile.estimatedElo} Elo
                      </span>
                      {activeProfile.externalSource && (
                        <span
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]"
                          title={`Последняя синхронизация: ${new Date(activeProfile.externalSource.lastSyncedAt).toLocaleString('ru-RU')}`}
                        >
                          <Globe className="h-3 w-3 text-[var(--accent-emerald)]" />
                          {activeProfile.externalSource.platform === 'chesscom' ? 'Chess.com' : 'Lichess'} · @{activeProfile.externalSource.username}
                        </span>
                      )}
                    </div>
                    {activeProfile.subtitle && (
                      <div className="text-xs text-[var(--text-muted)]">{activeProfile.subtitle}</div>
                    )}
                    <p className="max-w-2xl text-xs leading-relaxed text-[var(--text-secondary)]">
                      {activeProfile.styleSummary}
                    </p>
                  </div>
                </div>

                {/* Symmetric CTA Grid (no ragged flex-wrap stair-steps) */}
                <div className="space-y-1.5 xl:w-[332px] xl:shrink-0">
                  <div className={`grid gap-1.5 ${activeProfile.externalSource ? 'grid-cols-3' : 'grid-cols-2'}`}>
                    {activeProfile.externalSource && (
                      <button
                        type="button"
                        disabled={syncingProfileId === activeProfile.id}
                        onClick={handleSyncExternalProfile}
                        className="cf-btn gap-1 px-1.5 text-xs"
                        title={`Догрузить свежие партии с ${activeProfile.externalSource.platform === 'chesscom' ? 'Chess.com' : 'Lichess'} без дубликатов`}
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 shrink-0 ${syncingProfileId === activeProfile.id ? 'animate-spin text-[var(--accent-primary)]' : ''}`}
                        />
                        <span className="truncate">
                          {syncingProfileId === activeProfile.id ? 'Идёт...' : 'Обновить'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setLlmBriefOpen((v) => !v)}
                      className={`cf-btn gap-1 px-1.5 text-xs ${llmBriefOpen ? 'cf-chip-active' : ''}`}
                    >
                      <Bot className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">ИИ-разбор</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDeepScan}
                      className={`cf-btn gap-1 px-1.5 text-xs ${scanProgress ? 'border-[var(--accent-crimson)] text-[var(--accent-crimson)]' : ''}`}
                    >
                      {scanProgress ? (
                        <>
                          <SquareIcon className="h-3.5 w-3.5 shrink-0 fill-current" />
                          <span className="cf-num truncate">Стоп {scanProgress.pct}%</span>
                        </>
                      ) : (
                        <>
                          <Cpu className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">Скан SF</span>
                        </>
                      )}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => onStartSparring(activeProfile)}
                    className="cf-btn cf-btn-primary w-full text-xs"
                  >
                    <Swords className="h-4 w-4 shrink-0" />
                    <span>Спарринг с двойником</span>
                  </button>
                </div>
              </div>

              {syncStatusText && syncingProfileId === activeProfile.id && (
                <div className="mt-3 flex items-center gap-2 rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] px-3 py-2 text-xs text-[var(--accent-primary)]">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  <span>{syncStatusText}</span>
                </div>
              )}

              {syncBanner && (
                <div
                  className={`mt-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                    syncBanner.kind === 'ok'
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                      : 'border-red-500/35 bg-red-500/10 text-red-300'
                  }`}
                >
                  <span>{syncBanner.text}</span>
                  <button
                    type="button"
                    onClick={() => setSyncBanner(null)}
                    className="shrink-0 text-[11px] opacity-75 hover:opacity-100"
                  >
                    ✕
                  </button>
                </div>
              )}

              {llmBriefOpen && (
                <div className="mt-3.5">
                  <LlmCoachPanel
                    title={`ИИ-секундант · ${activeProfile.name}`}
                    quickPrompts={[
                      'Боевой план на матч',
                      'Как наказать его слабости?',
                      'Какой дебют выбрать против него?',
                    ]}
                    buildPrompt={(q) => buildGroundedScoutingPrompt(activeProfile, q)}
                    onOpenSettings={() => onOpenSettings?.()}
                  />
                </div>
              )}

              {scanProgress && (
                <div className="mt-3.5 space-y-1.5 rounded-xl bg-[var(--bg-elevated)] p-3">
                  <div className="flex justify-between text-xs">
                    <span className="truncate text-[var(--text-secondary)]">
                      Партия {scanProgress.gameIndex}/{scanProgress.totalGames}: {scanProgress.gameTitle}
                    </span>
                    <span className="cf-num font-mono font-bold text-[var(--accent-primary)]">
                      {scanProgress.pct}%
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-primary)]">
                    <div
                      className="h-full bg-[var(--accent-primary)] transition-all duration-200"
                      style={{ width: `${scanProgress.pct}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Quick Stats Bar */}
              <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[var(--border-subtle)] pt-3 sm:mt-4 sm:grid-cols-4 sm:gap-3 sm:pt-4">
                <div className="cf-elevated px-2.5 py-2 sm:px-3.5 sm:py-2.5">
                  <div className="text-[11px] text-[var(--text-muted)]">Партий</div>
                  <div className="cf-num mt-0.5 font-mono text-sm font-bold sm:text-base">
                    {activeProfile.sourceGamesCount}
                    {activeProfile.analyzedGamesCount > 0 && (
                      <span className="ml-1.5 text-[11px] font-normal text-[var(--accent-emerald)]">
                        ({activeProfile.analyzedGamesCount} SF)
                      </span>
                    )}
                  </div>
                </div>
                <div className="cf-elevated px-2.5 py-2 sm:px-3.5 sm:py-2.5">
                  <div className="text-[11px] text-[var(--text-muted)]">За белых</div>
                  <div className="cf-num mt-0.5 truncate font-mono text-sm font-bold text-[var(--text-primary)] sm:text-base">
                    {activeProfile.whiteStats.winRate}%
                    <span className="ml-1 text-[10.5px] font-normal text-[var(--text-muted)]">
                      +{activeProfile.whiteStats.wins} ={activeProfile.whiteStats.draws} -{activeProfile.whiteStats.losses}
                    </span>
                  </div>
                </div>
                <div className="cf-elevated px-2.5 py-2 sm:px-3.5 sm:py-2.5">
                  <div className="text-[11px] text-[var(--text-muted)]">За чёрных</div>
                  <div className="cf-num mt-0.5 truncate font-mono text-sm font-bold text-[var(--text-primary)] sm:text-base">
                    {activeProfile.blackStats.winRate}%
                    <span className="ml-1 text-[10.5px] font-normal text-[var(--text-muted)]">
                      +{activeProfile.blackStats.wins} ={activeProfile.blackStats.draws} -{activeProfile.blackStats.losses}
                    </span>
                  </div>
                </div>
                <div className="cf-elevated px-2.5 py-2 sm:px-3.5 sm:py-2.5">
                  <div className="text-[11px] text-[var(--text-muted)]">Средняя длина</div>
                  <div className="cf-num mt-0.5 truncate font-mono text-sm font-bold sm:text-base">
                    {Math.round(activeProfile.rawMetrics.avgGamePlies / 2)} ход.
                    <span className="ml-1 text-[10.5px] font-normal text-[var(--text-muted)]">
                      Ф {Math.round(activeProfile.rawMetrics.queenTradeRate * 100)}%
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Balanced 3-Column Sub-navigation Tabs */}
            <div className="grid grid-cols-3 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 lg:inline-grid lg:w-auto">
              <button
                type="button"
                onClick={() => setActiveTab('overview')}
                className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition lg:px-4 ${
                  activeTab === 'overview'
                    ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Target className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Обзор</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('openings')}
                className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition lg:px-4 ${
                  activeTab === 'openings'
                    ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0" />
                <span className="cf-num truncate">
                  Дебюты ({activeProfile.topOpeningsWhite.length + activeProfile.topOpeningsBlack.length})
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('puzzles')}
                className={`flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition lg:px-4 ${
                  activeTab === 'puzzles'
                    ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Crosshair className="h-3.5 w-3.5 shrink-0" />
                <span className="cf-num truncate">Задачи ({activeProfile.puzzles.length})</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                tabContentRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
              className="mt-auto flex w-full items-center justify-center gap-1 pt-1 text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)] lg:hidden"
            >
              <span>
                {activeTab === 'overview'
                  ? 'Style DNA, сильные и слабые стороны'
                  : activeTab === 'openings'
                    ? 'Дебютный репертуар и анти-дебют'
                    : 'Задачи из ошибок соперника'}
              </span>
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
          </div>

          <div ref={tabContentRef} className="scroll-mt-14">

          {/* TAB 1: OVERVIEW & STYLE DNA */}
          {activeTab === 'overview' && (
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[368px_minmax(0,1fr)]">
              {/* Left: Radar + 6 Axis Bars */}
              <div className="cf-card flex flex-col gap-4 p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">Style DNA (6 осей)</h2>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">0–100</span>
                </div>
                <RadarChart dna={activeProfile.styleDna} size={270} />
                <div className="grid grid-cols-2 gap-2.5 border-t border-[var(--border-subtle)] pt-4">
                  {DNA_LABELS.map(({ key, label, desc }) => {
                    const val = activeProfile.styleDna[key];
                    return (
                      <div key={key} className="cf-elevated space-y-1.5 p-2.5" title={desc}>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-[var(--text-secondary)]">{label}</span>
                          <span className="font-mono font-bold text-[var(--accent-primary)]">{val}</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-[var(--bg-primary)]">
                          <div
                            className="h-full rounded-full bg-[var(--accent-primary)]"
                            style={{ width: `${val}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Right: Strengths / Weaknesses + Gameplan + Phase Breakdown */}
              <div className="space-y-5">
                <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
                  {/* Strengths */}
                  <div className="cf-card space-y-3 p-4 lg:p-5">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--accent-emerald)]">
                      <TrendingUp className="h-4 w-4" /> Сильные стороны
                    </div>
                    <div className="space-y-2.5">
                      {activeProfile.strengths.map((s, i) => (
                        <div
                          key={i}
                          className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.06] p-3"
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                              {s.title}
                            </span>
                            {s.metric && (
                              <span className="shrink-0 font-mono text-[10px] font-bold text-[var(--accent-emerald)]">
                                {s.metric}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                            {s.detail}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Weaknesses */}
                  <div className="cf-card space-y-3 p-4 lg:p-5">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--accent-crimson)]">
                      <TrendingDown className="h-4 w-4" /> Слабые места и уязвимости
                    </div>
                    <div className="space-y-2.5">
                      {activeProfile.weaknesses.map((w, i) => (
                        <div
                          key={i}
                          className="rounded-xl border border-red-500/20 bg-red-500/[0.06] p-3"
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                              {w.title}
                            </span>
                            {w.metric && (
                              <span className="shrink-0 font-mono text-[10px] font-bold text-red-400">
                                {w.metric}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                            {w.detail}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Actionable Gameplan */}
                <div className="cf-card space-y-3 p-4 lg:p-5">
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--accent-primary)]">
                    <ShieldCheck className="h-4 w-4" /> План на партию · {activeProfile.name}
                  </div>
                  <div className="space-y-2">
                    {activeProfile.gameplanTips.map((tip, idx) => (
                      <div key={idx} className="cf-elevated flex items-start gap-3 p-3 text-xs leading-relaxed">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary-soft)] font-mono text-[11px] font-bold text-[var(--accent-primary)]">
                          {idx + 1}
                        </span>
                        <span className="text-[var(--text-primary)]">{tip}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Phase Accuracy Breakdown */}
                <div className="cf-card space-y-3 p-4 lg:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Профиль по фазам партии
                    </h3>
                    {!activeProfile.phaseStats.hasEngineData && (
                      <button
                        type="button"
                        onClick={handleDeepScan}
                        className="cf-btn px-2.5 py-1 text-[11px]"
                      >
                        <Cpu className="h-3 w-3" /> Посчитать точность Stockfish
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    {(
                      [
                        { label: 'Дебют (1–8 ход)', m: activeProfile.phaseStats.opening },
                        { label: 'Миттельшпиль', m: activeProfile.phaseStats.middlegame },
                        { label: 'Эндшпиль', m: activeProfile.phaseStats.endgame },
                      ] as const
                    ).map(({ label, m }) => (
                      <div key={label} className="cf-elevated space-y-1.5 p-3.5">
                        <div className="text-xs font-semibold">{label}</div>
                        <div className="font-mono text-lg font-bold text-[var(--accent-primary)]">
                          {m.accuracy !== undefined ? `${m.accuracy}%` : `${m.moveCount} ход.`}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {m.avgCpLoss !== undefined
                            ? `ACPL ${m.avgCpLoss} · ${m.blunders}?? ${m.mistakes}? ${m.inaccuracies}?!`
                            : 'Нажмите «Глубокий скан SF» для точного ACPL'}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: OPENINGS & ANTI-OPENING DRILL */}
          {activeTab === 'openings' && (
            <div className="space-y-5">
              {activeDrillLine && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold">Тренажёр анти-дебюта</h2>
                    <button
                      type="button"
                      onClick={() => setActiveDrillLine(null)}
                      className="cf-btn px-2.5 py-1 text-xs"
                    >
                      Свернуть тренажёр
                    </button>
                  </div>
                  <AntiOpeningDrill
                    profile={activeProfile}
                    line={activeDrillLine}
                    notation={prefs.notation}
                    overlays={prefs.overlays}
                    ecoReady={ecoReady}
                    onStartSparringFromPosition={(fen, userColor) =>
                      onStartSparring(activeProfile, fen, userColor)
                    }
                  />
                </div>
              )}

              <div className="cf-card p-4 lg:p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold">Частотный репертуар · {activeProfile.name}</h2>
                    <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                      Выберите линию, чтобы отработать контригру с проверкой Stockfish 19 и книги соперника или доиграть с двойником.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5 rounded-xl bg-[var(--bg-elevated)] p-1">
                    <button
                      type="button"
                      onClick={() => setOpeningColor('w')}
                      className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:flex-none ${
                        openingColor === 'w'
                          ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      Соперник белыми ({activeProfile.topOpeningsWhite.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpeningColor('b')}
                      className={`flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition sm:flex-none ${
                        openingColor === 'b'
                          ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      Соперник чёрными ({activeProfile.topOpeningsBlack.length})
                    </button>
                  </div>
                </div>

                {openingsList.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-8 text-center text-xs text-[var(--text-muted)]">
                    Недостаточно партий за выбранный цвет для построения дебютного репертуара.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {openingsList.map((line) => {
                      const cleanLine = ecoReady ? trimOpeningLineToEco(line) : { movesSan: line.movesSan };
                      return (
                      <div
                        key={line.id}
                        className="cf-elevated flex flex-col gap-3 p-3.5 md:flex-row md:items-center md:justify-between"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded bg-[var(--accent-primary-soft)] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[var(--accent-primary)]">
                              {line.ecoCode}
                            </span>
                            <span className="text-xs font-semibold">
                              {line.ruName ?? line.name}
                            </span>
                            {line.isWeakness && (
                              <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-red-400">
                                <AlertTriangle className="h-3 w-3" /> Уязвимость
                              </span>
                            )}
                            {line.isStrength && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-400">
                                Коронный
                              </span>
                            )}
                          </div>
                          <div className="font-chess truncate text-[11px] text-[var(--text-muted)]">
                            {cleanLine.movesSan
                              .slice(0, 10)
                              .map((s, idx) => `${idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}.` : ''}${formatSan(s, prefs.notation, idx % 2 === 0 ? 'w' : 'b')}`)
                              .join(' ')}
                          </div>
                          <div className="text-[11px] text-[var(--text-secondary)]">{line.antiPlan}</div>
                        </div>

                        <div className="flex shrink-0 items-center gap-3">
                          <div className="text-right font-mono">
                            <div className="text-xs font-bold">{line.winRate}%</div>
                            <div className="text-[10px] text-[var(--text-muted)]">{line.gamesCount} парт.</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setActiveDrillLine(line)}
                            className="cf-btn cf-btn-primary whitespace-nowrap px-3 py-1.5 text-xs"
                          >
                            Анти-дебют
                          </button>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: AUTO-GENERATED OPPONENT PUZZLES */}
          {activeTab === 'puzzles' && (
            <div className="space-y-4">
              {activeProfile.puzzles.length === 0 ? (
                <div className="cf-card flex flex-col items-center gap-3 p-10 text-center">
                  <Crosshair className="h-9 w-9 text-[var(--accent-primary)]" />
                  <h3 className="text-base font-semibold">Авто-задачи из ошибок ещё не сгенерированы</h3>
                  <p className="max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                    Запустите «Глубокий скан Stockfish» — движок просканирует партии {activeProfile.name}, найдёт реальные просчёты и соберёт задачи «Накажи ошибку» и «Защитись от коронного приёма».
                  </p>
                  <button
                    type="button"
                    onClick={handleDeepScan}
                    disabled={Boolean(scanProgress)}
                    className="cf-btn cf-btn-primary mt-1"
                  >
                    <Cpu className="h-4 w-4" /> Запустить скан и собрать задачи
                  </button>
                </div>
              ) : activePuzzle && puzzleFen ? (
                <div className="cf-card grid grid-cols-1 gap-5 p-4 lg:grid-cols-[minmax(0,480px)_1fr] lg:p-5">
                  <div className="mx-auto w-full max-w-[480px]">
                    <InteractiveBoard
                      fen={puzzleFen}
                      orientation={activePuzzle.sideToMove}
                      interactive={puzzleState !== 'solved'}
                      keepAwake={activeTab === 'puzzles' && Boolean(activePuzzle) && puzzleState !== 'solved'}
                      arrows={puzzleArrows}
                      overlays={{
                        ...prefs.overlays,
                        showControlHeatmap: false,
                        showHangingPieces: puzzleHangingCheck.active,
                      }}
                      onMove={handlePuzzleMove}
                    />
                  </div>

                  <div className="flex flex-col justify-between gap-4">
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                            activePuzzle.kind === 'punish'
                              ? 'bg-amber-500/15 text-amber-300'
                              : activePuzzle.kind === 'self_blunder'
                                ? 'bg-blue-500/15 text-blue-300'
                                : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {activePuzzle.kind === 'punish'
                            ? 'Накажи ошибку соперника'
                            : activePuzzle.kind === 'self_blunder'
                              ? 'Исправь свой зевок'
                              : 'Защитись от приёма'}
                        </span>
                        <span className="font-mono text-xs text-[var(--text-muted)]">
                          Задача {puzzleIdx + 1} / {activeProfile.puzzles.length}
                        </span>
                      </div>

                      <div className="text-sm font-semibold">
                        {activePuzzle.gameTitle} · ход {activePuzzle.moveNumber}
                      </div>

                      <div className="cf-elevated p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                        {activePuzzle.hint}
                      </div>

                      {puzzleState === 'solved' && (
                        <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3.5 text-xs text-emerald-300">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                          <div className="space-y-1">
                            <div className="font-semibold">
                              Верно! Сильнейшее продолжение:{' '}
                              {formatSan(activePuzzle.bestMoveSan, prefs.notation, activePuzzle.sideToMove)}
                            </div>
                            <div className="font-chess text-[11px] opacity-85">
                              Линия Stockfish:{' '}
                              {activePuzzle.pvSan
                                .slice(0, 6)
                                .map((s) => formatSan(s, prefs.notation))
                                .join(' ')}
                            </div>
                          </div>
                        </div>
                      )}

                      {puzzleState === 'wrong' && (
                        <div className="rounded-xl border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-300">
                          Неточный ход. Попробуйте найти более жёсткое наказание или возьмите подсказку.
                        </div>
                      )}

                      {/* Compact puzzle selector chips */}
                      <div className="flex flex-wrap gap-1.5 pt-2">
                        {activeProfile.puzzles.map((p, idx) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => setPuzzleIdx(idx)}
                            className={`cf-num flex h-9 w-9 items-center justify-center rounded-lg border font-mono text-xs font-semibold transition ${
                              idx === puzzleIdx
                                ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]'
                                : solvedPuzzleIds.has(p.id)
                                  ? 'border-[var(--accent-emerald)] bg-[var(--accent-emerald-soft)] text-[var(--accent-emerald)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                            }`}
                          >
                            {idx + 1}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)] pt-3 sm:flex sm:flex-wrap sm:items-center sm:gap-2">
                      <button
                        type="button"
                        onClick={() => setPuzzleHintShown(true)}
                        disabled={puzzleState === 'solved'}
                        className="cf-btn text-xs"
                      >
                        <Lightbulb className="h-3.5 w-3.5 shrink-0" /> Подсказка
                      </button>
                      <button
                        type="button"
                        aria-pressed={puzzleHangingCheck.active}
                        onClick={puzzleHangingCheck.toggle}
                        disabled={puzzleState === 'solved'}
                        title="Проверить фигуры под угрозой (подсказка на текущую задачу)"
                        className={`cf-btn text-xs ${puzzleHangingCheck.active ? 'cf-chip-active' : ''}`}
                      >
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" /> {puzzleHangingCheck.buttonLabel}
                      </button>
                      {puzzleIdx + 1 < activeProfile.puzzles.length && (
                        <button
                          type="button"
                          onClick={() => setPuzzleIdx((i) => i + 1)}
                          className="cf-btn cf-btn-primary col-span-2 text-xs sm:ml-auto sm:w-auto"
                        >
                          Следующая задача
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          )}
          </div>
        </section>
      ) : (
        <div className="cf-card flex items-center justify-center p-12 text-sm text-[var(--text-muted)]">
          Загрузка пресетов легенд...
        </div>
      )}

      {/* CREATE DOSSIER MODAL */}
      <ModalDialog
        open={createOpen}
        title="Создать двойника / досье игрока"
        onClose={() => setCreateOpen(false)}
      >
        <div className="space-y-4">
          {/* Mode Switch: 1-Click Chess.com/Lichess vs Existing PGN Library */}
          <div className="grid grid-cols-1 gap-1.5 rounded-xl bg-[var(--bg-elevated)] p-1 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => {
                setCreateTab('online');
                setCreateError(null);
              }}
              className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                createTab === 'online'
                  ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <Globe className="h-3.5 w-3.5 shrink-0" />
              Сразу с Chess.com / Lichess
            </button>
            <button
              type="button"
              onClick={() => {
                setCreateTab('library');
                setCreateError(null);
              }}
              className={`flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                createTab === 'library'
                  ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm'
                  : 'text-[var(--text-muted)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0" />
              Из библиотеки PGN ({playerCandidates.length})
            </button>
          </div>

          {createTab === 'online' ? (
            <form onSubmit={handleCreateFromExternal} className="space-y-3.5">
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                Введите ник (или ссылку на профиль) — ChessForge сам скачает последние партии, сохранит их без дубликатов, построит Style DNA, дебютную книгу и привяжет аккаунт для обновлений в 1 клик.
              </p>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setExtPlatform('chesscom')}
                  className={`cf-btn py-2 text-xs ${extPlatform === 'chesscom' ? 'cf-chip-active' : ''}`}
                >
                  Chess.com
                </button>
                <button
                  type="button"
                  onClick={() => setExtPlatform('lichess')}
                  className={`cf-btn py-2 text-xs ${extPlatform === 'lichess' ? 'cf-chip-active' : ''}`}
                >
                  Lichess.org
                </button>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                  Ник или ссылка на профиль
                </label>
                <input
                  type="text"
                  value={extUsername}
                  onChange={(e) => setExtUsername(e.target.value)}
                  placeholder={
                    extPlatform === 'chesscom'
                      ? 'Например: Hikaru или https://www.chess.com/member/hikaru'
                      : 'Например: DrNykterstein или https://lichess.org/@/DrNykterstein'
                  }
                  disabled={Boolean(extBusyText)}
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm outline-none focus:border-[var(--accent-primary)]"
                  required
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    Выборка партий
                  </label>
                  <select
                    value={extMaxGames}
                    onChange={(e) => setExtMaxGames(Number(e.target.value))}
                    disabled={Boolean(extBusyText)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-2 text-xs"
                  >
                    <option value={25}>Последние 25 (быстро)</option>
                    <option value={40}>Последние 40 (оптимально)</option>
                    <option value={75}>Последние 75 (точный дебют)</option>
                    <option value={100}>Последние 100 (максимум)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                    Контроль времени
                  </label>
                  <select
                    value={extPerfType}
                    onChange={(e) => setExtPerfType(e.target.value)}
                    disabled={Boolean(extBusyText)}
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-2.5 py-2 text-xs"
                  >
                    <option value="blitz,rapid,classical">Блиц + Рапид + Классика</option>
                    <option value="all">Все контроли (вкл. пулю и переписку)</option>
                    <option value="rapid,classical">Только Рапид и Классика</option>
                    <option value="blitz">Только Блиц</option>
                    <option value="bullet">Только Пуля</option>
                  </select>
                </div>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={newIsSelf}
                  onChange={(e) => setNewIsSelf(e.target.checked)}
                  disabled={Boolean(extBusyText)}
                  className="accent-[var(--accent-primary)]"
                />
                <UserCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                Это мой профиль (собирать задачи из моих зевков)
              </label>

              {extBusyText && (
                <div className="flex items-center gap-2 rounded-lg border border-[var(--accent-primary)] bg-[var(--accent-primary-soft)] p-3 text-xs text-[var(--accent-primary)]">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  <span>{extBusyText}</span>
                </div>
              )}

              {createError && (
                <div className="rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-400">
                  {createError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
                <button type="button" onClick={() => setCreateOpen(false)} className="cf-btn text-xs">
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={Boolean(extBusyText) || !extUsername.trim()}
                  className="cf-btn cf-btn-primary text-xs"
                >
                  {extBusyText && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Скачать и создать двойника
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                Выберите игрока из уже загруженных в библиотеку PGN-партий или введите часть фамилии/ника.
              </p>

              <div>
                <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                  Имя / ник игрока
                </label>
                <input
                  type="text"
                  value={newPlayerName}
                  onChange={(e) => setNewPlayerName(e.target.value)}
                  placeholder="Например: DrNykterstein, Paul Morphy или ваш ник"
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] px-3 py-2 text-sm outline-none focus:border-[var(--accent-primary)]"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={newIsSelf}
                  onChange={(e) => setNewIsSelf(e.target.checked)}
                  className="accent-[var(--accent-primary)]"
                />
                <UserCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                Это мои партии (собирать задачи из моих зевков для работы над ошибками)
              </label>

              {playerCandidates.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Игроки в вашей библиотеке ({playerCandidates.length})
                  </div>
                  <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto rounded-xl bg-[var(--bg-primary)] p-2.5">
                    {playerCandidates.slice(0, 24).map((cand) => (
                      <button
                        key={cand.name}
                        type="button"
                        onClick={() => setNewPlayerName(cand.name)}
                        className={`cf-btn px-2.5 py-1 text-xs ${
                          newPlayerName.toLowerCase() === cand.name.toLowerCase() ? 'cf-chip-active' : ''
                        }`}
                      >
                        <span>{cand.name}</span>
                        <span className="font-mono text-[10px] opacity-70">({cand.total})</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {createError && (
                <div className="rounded-lg border border-red-500/35 bg-red-500/10 p-3 text-xs text-red-400">
                  {createError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => {
                    setCreateOpen(false);
                    onOpenImport();
                  }}
                  className="cf-btn text-xs"
                >
                  <Upload className="h-3.5 w-3.5" /> Импортировать .pgn файл
                </button>
                <div className="ml-auto flex flex-wrap gap-2">
                  <button type="button" onClick={() => setCreateOpen(false)} className="cf-btn text-xs">
                    Отмена
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCreateProfile()}
                    className="cf-btn cf-btn-primary text-xs"
                  >
                    Построить досье
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </ModalDialog>

      {/* MOBILE ROSTER BOTTOM SHEET */}
      <BottomSheet
        open={rosterSheetOpen}
        title={`База досье (${allProfiles.length})`}
        onClose={() => setRosterSheetOpen(false)}
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setRosterSheetOpen(false);
                setCreateError(null);
                setCreateTab('online');
                setCreateOpen(true);
              }}
              className="cf-btn cf-btn-primary text-xs"
            >
              <Plus className="h-4 w-4 shrink-0" />
              <span className="truncate">Создать досье</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRosterSheetOpen(false);
                onOpenImport();
              }}
              className="cf-btn text-xs"
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span className="truncate">Импорт PGN</span>
            </button>
          </div>

          {customProfiles.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Мои досье ({customProfiles.length})
              </div>
              {customProfiles.map((p) => {
                const active = activeProfile?.id === p.id;
                return (
                  <div
                    key={p.id}
                    className={`flex items-center gap-1 rounded-xl border transition ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(p.id);
                        setRosterSheetOpen(false);
                      }}
                      className="flex min-h-[48px] min-w-0 flex-1 items-center gap-2.5 px-3 py-2 text-left"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] font-mono text-xs font-bold text-[var(--accent-primary)]">
                        {p.avatarBadge ?? p.name.slice(0, 2).toUpperCase()}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold">{p.name}</div>
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                          {p.sourceGamesCount} парт. · ~{p.estimatedElo}
                        </div>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteOpponent(p.id)}
                      className="mr-1.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--accent-crimson-soft)] hover:text-[var(--accent-crimson)]"
                      aria-label={`Удалить досье ${p.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Легенды шахмат ({legendProfiles.length})
            </div>
            {legendProfiles.map((p) => {
              const active = activeProfile?.id === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(p.id);
                    setRosterSheetOpen(false);
                  }}
                  className={`flex min-h-[48px] w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left transition ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]'
                  }`}
                >
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold ${
                      active
                        ? 'bg-[var(--accent-primary)] text-[var(--accent-primary-ink)]'
                        : 'bg-[var(--bg-surface)] text-[var(--accent-primary)]'
                    }`}
                  >
                    {p.avatarBadge}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold">{p.name}</div>
                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                      {p.styleArchetype}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </BottomSheet>
    </div>
  );
};
