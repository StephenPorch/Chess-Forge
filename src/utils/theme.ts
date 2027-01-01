import type { BoardThemeId, ThemePreference, UiPaletteId } from '../types/chess';

export const COLOR_SCHEME_KEY = 'cf-color-scheme';
export const UI_PALETTE_KEY = 'cf-ui-palette';

export interface UiPaletteMeta {
  id: UiPaletteId;
  name: string;
  subtitle: string;
  pairedBoard: BoardThemeId;
  darkBg: string;
  darkSurface: string;
  darkAccent: string;
  lightBg: string;
  lightAccent: string;
}

export const UI_PALETTES: readonly UiPaletteMeta[] = [
  {
    id: 'obsidian',
    name: 'Obsidian Club',
    subtitle: 'Тёплый обсидиан, латунь и Newsreader',
    pairedBoard: 'walnut',
    darkBg: '#11100E',
    darkSurface: '#1A1815',
    darkAccent: '#E0A74B',
    lightBg: '#F5F1E9',
    lightAccent: '#B07418',
  },
  {
    id: 'arena',
    name: 'Arena Slate',
    subtitle: 'Угольный графит и турнирный изумруд',
    pairedBoard: 'emerald',
    darkBg: '#0F1114',
    darkSurface: '#171B20',
    darkAccent: '#22C55E',
    lightBg: '#F2F4F2',
    lightAccent: '#15803D',
  },
  {
    id: 'pulse',
    name: 'Pulse Arena',
    subtitle: 'Тёмный сланец и нефритовый акцент',
    pairedBoard: 'slate',
    darkBg: '#0B1016',
    darkSurface: '#131B24',
    darkAccent: '#10B981',
    lightBg: '#F1F5F9',
    lightAccent: '#059669',
  },
] as const;

export function isValidUiPalette(v: unknown): v is UiPaletteId {
  return v === 'obsidian' || v === 'arena' || v === 'pulse';
}

export function getUiPaletteMeta(palette?: UiPaletteId): UiPaletteMeta {
  const id: UiPaletteId = isValidUiPalette(palette) ? palette : 'obsidian';
  return UI_PALETTES.find((p) => p.id === id) ?? UI_PALETTES[0];
}

export function resolveThemeColor(pref: ThemePreference, palette?: UiPaletteId): string {
  const meta = getUiPaletteMeta(palette);
  const isDark =
    pref === 'dark' ||
    (pref === 'system' &&
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
  return isDark ? meta.darkBg : meta.lightBg;
}

export function syncThemeColorMeta(pref: ThemePreference, palette?: UiPaletteId): void {
  if (typeof document === 'undefined') return;
  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta) {
    const activePalette: UiPaletteId = isValidUiPalette(palette)
      ? palette
      : isValidUiPalette(document.documentElement.dataset.palette)
        ? (document.documentElement.dataset.palette as UiPaletteId)
        : 'obsidian';
    themeMeta.content = resolveThemeColor(pref, activePalette);
  }
}

export function applyColorScheme(pref: ThemePreference, palette?: UiPaletteId): void {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const content = pref === 'system' ? 'light dark' : pref;
  if (meta) meta.content = content;
  try {
    localStorage.setItem(COLOR_SCHEME_KEY, content);
  } catch {
    // storage disabled
  }
  syncThemeColorMeta(pref, palette);
}

export function applyUiPalette(palette: UiPaletteId, pref?: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const safe: UiPaletteId = isValidUiPalette(palette) ? palette : 'obsidian';
  document.documentElement.dataset.palette = safe;
  try {
    localStorage.setItem(UI_PALETTE_KEY, safe);
  } catch {
    // storage disabled
  }
  syncThemeColorMeta(pref ?? readStoredColorScheme(), safe);
}

export function applyBoardTheme(theme: BoardThemeId): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.boardTheme = theme;
}

export function readStoredColorScheme(): ThemePreference {
  try {
    const val = localStorage.getItem(COLOR_SCHEME_KEY);
    if (val === 'light') return 'light';
    if (val === 'light dark') return 'system';
    return 'dark';
  } catch {
    return 'dark';
  }
}

export function readStoredUiPalette(): UiPaletteId {
  try {
    const val = localStorage.getItem(UI_PALETTE_KEY);
    if (isValidUiPalette(val)) return val;
    return 'obsidian';
  } catch {
    return 'obsidian';
  }
}
