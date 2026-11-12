/**
 * The window's own colours, which must equal the page's (renderer styles/app.css, --background and the caption
 * colours): the window paints them before the page loads and around Windows' caption buttons, so any difference is
 * a flash on open or a seam at the top right. tests/design-contrast.test.ts checks the backgrounds match.
 */
import type { BrowserWindow, TitleBarOverlayOptions } from "electron";

export const WINDOW_BACKGROUND = {
  light: "#ffffff",
  dark: "#0e0e0f",
} as const;

/** Caption buttons (minimise, maximise, close) drawn by Windows over the page's top bar, in the page's colours. */
const CAPTION_SYMBOL = { light: "#6b6b72", dark: "#a0a0a9" } as const;

/** Height of the page's top bar (renderer frame, `h-11`), so the caption buttons line up with it. */
export const TITLE_BAR_HEIGHT = 44;

export function titleBarOverlay(dark: boolean): TitleBarOverlayOptions {
  const theme = dark ? "dark" : "light";
  return { color: WINDOW_BACKGROUND[theme], symbolColor: CAPTION_SYMBOL[theme], height: TITLE_BAR_HEIGHT };
}

/** Repaints a window's background and caption buttons for the current theme. */
export function applyTheme(win: BrowserWindow, dark: boolean): void {
  if (win.isDestroyed()) return;
  win.setBackgroundColor(WINDOW_BACKGROUND[dark ? "dark" : "light"]);
  win.setTitleBarOverlay(titleBarOverlay(dark));
}
