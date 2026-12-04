/**
 * The window's own colours, which must equal the page's (renderer styles/app.css, --background, --scrim and the
 * caption colours): the window paints them before the page loads and around Windows' caption buttons, so any
 * difference is a flash on open or a seam at the top right. tests/design-contrast.test.ts checks they match.
 */
import type { BrowserWindow, TitleBarOverlayOptions } from "electron";

export const WINDOW_BACKGROUND = {
  light: "#ffffff",
  dark: "#0a0a0a",
} as const;

export const TITLE_BAR_BACKGROUND = { light: "#f1f3f6", dark: "#15181e" } as const;

/** Caption buttons (minimise, maximise, close) drawn by Windows over the page's top bar, in the page's colours. */
const CAPTION_SYMBOL = { light: "#606875", dark: "#a1a1aa" } as const;

/**
 * The page's modal scrim (app.css `--scrim`): a colour and an opacity laid over the whole page, top bar included.
 * Windows' caption buttons sit outside the page and cannot be covered, so main paints their backdrop with the same
 * blend while a scrim is up (D-P2b-06).
 */
export const SCRIM = {
  light: { rgb: [10, 10, 12], alpha: 0.32 },
  dark: { rgb: [0, 0, 0], alpha: 0.55 },
} as const;

/** The scrim's fades in app.css (`--animate-fade-in` / `-out`), so the caption backdrop dims in step with the page. */
export const SCRIM_FADE_MS = { in: 180, out: 140 } as const;

/** Height of the page's top bar (renderer frame, `h-11`), so the caption buttons line up with it. */
export const TITLE_BAR_HEIGHT = 44;

type Theme = keyof typeof WINDOW_BACKGROUND;

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(rgb: readonly number[]): string {
  return `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

/** The caption background with the scrim laid over it at `amount` (0 = none, 1 = fully up). */
export function dimmed(theme: Theme, amount: number): string {
  const bg = hexToRgb(TITLE_BAR_BACKGROUND[theme]);
  const { rgb, alpha } = SCRIM[theme];
  const a = alpha * Math.min(1, Math.max(0, amount));
  return rgbToHex(bg.map((c, i) => c * (1 - a) + (rgb[i] ?? 0) * a));
}

export function titleBarOverlay(dark: boolean, scrim = 0): TitleBarOverlayOptions {
  const theme: Theme = dark ? "dark" : "light";
  return { color: dimmed(theme, scrim), symbolColor: CAPTION_SYMBOL[theme], height: TITLE_BAR_HEIGHT };
}

/** Repaints a window's background and caption buttons for the current theme (and its scrim, if one is up). */
export function applyTheme(win: BrowserWindow, dark: boolean, scrim = 0): void {
  if (win.isDestroyed()) return;
  win.setBackgroundColor(WINDOW_BACKGROUND[dark ? "dark" : "light"]);
  win.setTitleBarOverlay(titleBarOverlay(dark, scrim));
}

/**
 * How far a scrim fade has gone at `t` (0..1 of its duration), close to the page's curves: in is an ease-out (the
 * page uses ease-out-quint), out is an ease-in.
 */
export function scrimProgress(t: number, shown: boolean): number {
  const x = Math.min(1, Math.max(0, t));
  return shown ? 1 - (1 - x) ** 5 : x ** 2;
}
