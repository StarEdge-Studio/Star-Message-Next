/**
 * Visual tokens, ported from StarEdge-Studio/star-message's Material 3
 * Expressive "森屿松绿" (sage) palette.
 *
 * Deliberately in-memory only: nothing here is written to localStorage or
 * sessionStorage. The reference project keeps its theme the same way, and this
 * app's identity is room-scoped and must never be persisted, so adding a second
 * thing that survives a reload would only invite confusion about what survives.
 */
export type ColorMode = 'light' | 'dark';

export interface M3ETokens {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  onTertiary: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  surface: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  onSurface: string;
  onSurfaceVariant: string;
  outline: string;
  outlineVariant: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  bubbleSelf: string;
  onBubbleSelf: string;
  bubblePeer: string;
  onBubblePeer: string;
}

/** Botanical sage and warm linen. */
export const SAGE_LIGHT: M3ETokens = {
  primary: '#216850',
  onPrimary: '#FFFFFF',
  primaryContainer: '#BEEFD6',
  onPrimaryContainer: '#052117',
  secondary: '#4C6357',
  onSecondary: '#FFFFFF',
  secondaryContainer: '#CFE8DA',
  onSecondaryContainer: '#0A1F16',
  tertiary: '#A84E32',
  onTertiary: '#FFFFFF',
  tertiaryContainer: '#FFDBD0',
  onTertiaryContainer: '#3B0D02',
  surface: '#F6F4EE',
  surfaceContainerLowest: '#FFFFFF',
  surfaceContainerLow: '#F0EDE5',
  surfaceContainer: '#EAE6DC',
  surfaceContainerHigh: '#E3DFD4',
  surfaceContainerHighest: '#DCD7CA',
  onSurface: '#191D1A',
  onSurfaceVariant: '#424944',
  outline: '#727973',
  outlineVariant: '#C2C8C1',
  error: '#B63B24',
  onError: '#FFFFFF',
  errorContainer: '#FFDAD2',
  onErrorContainer: '#3D0902',
  bubbleSelf: '#1F644C',
  onBubbleSelf: '#FFFFFF',
  bubblePeer: '#FFFFFF',
  onBubblePeer: '#191D1A',
};

export const SAGE_DARK: M3ETokens = {
  primary: '#8BD7B6',
  onPrimary: '#003827',
  primaryContainer: '#04513B',
  onPrimaryContainer: '#A8F4D2',
  secondary: '#B3CCBF',
  onSecondary: '#1E352B',
  secondaryContainer: '#354B40',
  onSecondaryContainer: '#CFE8DA',
  tertiary: '#F7B59E',
  onTertiary: '#581E0B',
  tertiaryContainer: '#7B341D',
  onTertiaryContainer: '#FFDBD0',
  surface: '#101512',
  surfaceContainerLowest: '#0A0E0C',
  surfaceContainerLow: '#161C18',
  surfaceContainer: '#1B221E',
  surfaceContainerHigh: '#242C27',
  surfaceContainerHighest: '#2F3832',
  onSurface: '#E2E6E0',
  onSurfaceVariant: '#BFC8C1',
  outline: '#89938C',
  outlineVariant: '#3F4942',
  error: '#FFB4A3',
  onError: '#651305',
  errorContainer: '#8E2311',
  onErrorContainer: '#FFDAD2',
  bubbleSelf: '#1E5B45',
  onBubbleSelf: '#E9FFF3',
  bubblePeer: '#212A24',
  onBubblePeer: '#E2E6E0',
};

const TOKENS: Record<ColorMode, M3ETokens> = { light: SAGE_LIGHT, dark: SAGE_DARK };

const CSS_VARS: Record<keyof M3ETokens, string> = {
  primary: '--md-primary',
  onPrimary: '--md-on-primary',
  primaryContainer: '--md-primary-container',
  onPrimaryContainer: '--md-on-primary-container',
  secondary: '--md-secondary',
  onSecondary: '--md-on-secondary',
  secondaryContainer: '--md-secondary-container',
  onSecondaryContainer: '--md-on-secondary-container',
  tertiary: '--md-tertiary',
  onTertiary: '--md-on-tertiary',
  tertiaryContainer: '--md-tertiary-container',
  onTertiaryContainer: '--md-on-tertiary-container',
  surface: '--md-surface',
  surfaceContainerLowest: '--md-surface-lowest',
  surfaceContainerLow: '--md-surface-low',
  surfaceContainer: '--md-surface-container',
  surfaceContainerHigh: '--md-surface-high',
  surfaceContainerHighest: '--md-surface-highest',
  onSurface: '--md-on-surface',
  onSurfaceVariant: '--md-on-surface-variant',
  outline: '--md-outline',
  outlineVariant: '--md-outline-variant',
  error: '--md-error',
  onError: '--md-on-error',
  errorContainer: '--md-error-container',
  onErrorContainer: '--md-on-error-container',
  bubbleSelf: '--md-bubble-self',
  onBubbleSelf: '--md-on-bubble-self',
  bubblePeer: '--md-bubble-peer',
  onBubblePeer: '--md-on-bubble-peer',
};

/** Follow the OS unless the user has flipped it this session. */
export function detectInitialColorMode(): ColorMode {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export function applyThemeToDocument(mode: ColorMode): void {
  const tokens = TOKENS[mode];
  const root = document.documentElement;
  root.dataset.mode = mode;

  for (const [key, cssVar] of Object.entries(CSS_VARS) as Array<[keyof M3ETokens, string]>) {
    root.style.setProperty(cssVar, tokens[key]);
  }

  // Keep the browser's own chrome (mobile address bar, etc.) on the same surface.
  let meta = document.querySelector('meta[name="theme-color"]:not([media])') as HTMLMetaElement | null;
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = tokens.surface;
}
