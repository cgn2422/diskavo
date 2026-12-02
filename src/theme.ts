/**
 * Theme preference: 'system' (follows the Windows light/dark setting), 'light' or 'dark'.
 * The choice is stored locally in localStorage; if unreadable, the system is assumed.
 */
export type ThemePreference = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'deepclean.theme';

export function getThemePreference(): ThemePreference {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    /* storage unavailable: fall back to system theme */
  }
  return 'system';
}

export function setThemePreference(pref: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    /* not persisted, but still applied for this session */
  }
  applyTheme(pref);
}

function applyTheme(pref: ThemePreference): void {
  const root = document.documentElement;
  if (pref === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', pref);
}

export function applyStoredTheme(): void {
  applyTheme(getThemePreference());
}
