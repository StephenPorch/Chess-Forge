import type { BoardThemeId, ThemePreference } from '../types/chess';

const COLOR_SCHEME_KEY = 'cf-color-scheme';

export function applyColorScheme(pref: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const content = pref === 'system' ? 'light dark' : pref;
  if (meta) meta.content = content;
  try {
    if (pref === 'system') {
      localStorage.setItem(COLOR_SCHEME_KEY, 'light dark');
    } else {
      localStorage.setItem(COLOR_SCHEME_KEY, pref);
    }
  } catch {
    // storage disabled
  }

  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeMeta) {
    const isDark =
      pref === 'dark' ||
      (pref === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    themeMeta.content = isDark ? '#101318' : '#f4f1ea';
  }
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
