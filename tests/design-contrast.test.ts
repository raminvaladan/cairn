/**
 * Contrast of every text and control colour pair the design uses, in both themes, read from the stylesheet itself
 * (apps/desktop/src/renderer/src/styles/app.css), so a token change that breaks AA fails here. Brief §6.7: contrast
 * at AA. Text needs 4.5:1, a control's outline and the focus ring 3:1 (WCAG 2.2, 1.4.3 and 1.4.11).
 *
 * Lives under tests/ because it reads the file with node:fs, which the renderer area may not import.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrast, over, parseHex, type Rgb } from "../apps/desktop/src/renderer/src/lib/contrast.js";

const css = readFileSync(new URL("../apps/desktop/src/renderer/src/styles/app.css", import.meta.url), "utf8");

function block(selectorStart: string): Record<string, string> {
  const at = css.indexOf(selectorStart);
  if (at < 0) throw new Error(`no block starting ${selectorStart}`);
  const open = css.indexOf("{", at);
  const close = css.indexOf("}", open);
  const tokens: Record<string, string> = {};
  for (const m of css.slice(open + 1, close).matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{3,6})\s*;/g)) tokens[m[1]!] = m[2]!;
  return tokens;
}

const THEMES = {
  light: block(':root,\n[data-theme="light"] {'),
  dark: block('[data-theme="dark"] {'),
};
const darkFromSystem = block(':root:not([data-theme="light"]) {');

/** Text pairs: [text token, surface token]. */
const TEXT: [string, string][] = [
  ...["background", "card", "muted", "accent"].flatMap((s): [string, string][] => [
    ["foreground", s],
    ["muted-foreground", s],
  ]),
  ["subtle-foreground", "background"],
  ["subtle-foreground", "card"],
  // Line numbers in a diff sit on the added and removed lines.
  ["muted-foreground", "diff-add"],
  ["muted-foreground", "diff-del"],
  ["primary-foreground", "primary"],
  ...["success", "warning", "danger", "info"].flatMap((t): [string, string][] => [
    [t, "background"],
    [t, "card"],
    [t, `${t}-soft`],
  ]),
  ["diff-add-fg", "diff-add"],
  ["diff-add-fg", "diff-add-strong"],
  ["diff-del-fg", "diff-del"],
  ["diff-del-fg", "diff-del-strong"],
  ["foreground", "diff-add"],
  ["foreground", "diff-del"],
  ["foreground", "diff-add-strong"],
  ["foreground", "diff-del-strong"],
];

/** Non-text pairs (3:1). */
const CONTROL: [string, string][] = [
  ["control-border", "background"],
  ["control-border", "card"],
  ["ring", "background"],
  ["ring", "card"],
  ["primary", "background"],
];

function rgb(theme: Record<string, string>, name: string): Rgb {
  const value = theme[name];
  if (!value) throw new Error(`token --${name} missing`);
  return parseHex(value);
}

const report: string[] = [];

describe.each(Object.entries(THEMES))("contrast, %s theme", (themeName, theme) => {
  it.each(TEXT)("text --%s on --%s is at least 4.5:1", (fg, bg) => {
    const ratio = contrast(rgb(theme, fg), rgb(theme, bg));
    report.push(`${themeName}\t${fg} on ${bg}\t${ratio.toFixed(2)}`);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
  it.each(CONTROL)("control --%s on --%s is at least 3:1", (fg, bg) => {
    const ratio = contrast(rgb(theme, fg), rgb(theme, bg));
    report.push(`${themeName}\t${fg} on ${bg}\t${ratio.toFixed(2)}`);
    expect(ratio).toBeGreaterThanOrEqual(3);
  });
  it.each(["background", "card", "muted"])("the focus ring (text colour at 55 %%) on --%s is at least 3:1", (bg) => {
    const surface = rgb(theme, bg);
    const ring = over(rgb(theme, "foreground"), 0.55, surface);
    const ratio = contrast(ring, surface);
    report.push(`${themeName}\tfocus ring on ${bg}\t${ratio.toFixed(2)}`);
    expect(ratio).toBeGreaterThanOrEqual(3);
  });
});

describe("theme definitions", () => {
  it("defines dark the same way for the system setting and for data-theme=dark", () => {
    expect(darkFromSystem).toEqual(THEMES.dark);
  });
  it("defines the same tokens in both themes", () => {
    expect(Object.keys(THEMES.dark).sort()).toEqual(Object.keys(THEMES.light).sort());
  });
  it("matches the window background colours main uses (no flash on open)", () => {
    const main = readFileSync(new URL("../apps/desktop/src/main/theme.ts", import.meta.url), "utf8");
    expect(main).toContain(`light: "${THEMES.light["background"]}"`);
    expect(main).toContain(`dark: "${THEMES.dark["background"]}"`);
    // P2b: main paints the caption buttons' backdrop under a scrim with app.css's own --scrim (D-P2b-06).
    // In app.css order: light (:root), dark from the system, dark for a [data-theme] subtree.
    const scrims = [...css.matchAll(/--scrim:\s*rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)/g)].map((m) => `{ rgb: [${m[1]}, ${m[2]}, ${m[3]}], alpha: ${Number(m[4])} }`);
    expect(scrims).toHaveLength(3);
    expect(scrims[1]).toBe(scrims[2]);
    expect(main).toContain(`light: ${scrims[0]}`);
    expect(main).toContain(`dark: ${scrims[1]}`);
  });
  it("writes the measured ratios to artifacts/p2/contrast.tsv", () => {
    mkdirSync(new URL("../artifacts/p2/", import.meta.url), { recursive: true });
    writeFileSync(new URL("../artifacts/p2/contrast.tsv", import.meta.url), `theme\tpair\tratio\n${report.join("\n")}\n`);
    expect(report.length).toBe(2 * (TEXT.length + CONTROL.length + 3));
  });
});
