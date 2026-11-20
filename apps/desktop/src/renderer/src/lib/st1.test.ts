/**
 * ST1 (item 30) in the window's own list: every setting has a section and one plain line, ids are unique, the search
 * reads names, lines, section titles and keywords (every word must match), an empty section is not shown, and the
 * words for which value wins for a project: the stricter one, always.
 */
import { describe, expect, it } from "vitest";
import { SECTIONS, SETTINGS, searchSettings, sectionsOf, winsWords } from "./settings";

describe("ST1: the settings list", () => {
  it("every setting has a known section, a unique id and one plain line of explanation", () => {
    const ids = SETTINGS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const d of SETTINGS) {
      expect(SECTIONS.some((s) => s.id === d.section), d.id).toBe(true);
      expect(d.line.length, d.id).toBeGreaterThan(20);
      expect(d.line.length, d.id).toBeLessThanOrEqual(240);
      expect(d.line.includes("\n"), d.id).toBe(false);
    }
    // Every section has at least one setting (an empty section would not be drawn at all).
    expect(sectionsOf(SETTINGS).map((s) => s.id)).toEqual(SECTIONS.map((s) => s.id));
  });

  it("the settings each earlier phase left are all here", () => {
    for (const id of ["theme", "github-account", "upfork-account", "accounts", "learning", "orchestra", "no-progress", "contract-wait", "checker-always", "large", "ask-default", "ask-no-assume", "ask-stops", "knowledge", "lessons", "sharing", "memory", "map", "notify", "keep-awake", "proxy", "attempts", "auto-archive", "transfer"]) {
      expect(SETTINGS.some((d) => d.id === id), id).toBe(true);
    }
    // Per project: the four switches that have a value of their own for each project.
    expect(SETTINGS.filter((d) => d.scope === "project").map((d) => d.id).sort()).toEqual(["knowledge", "lessons", "map", "memory"]);
  });

  it("search reads names, lines, section titles and keywords; every word must match; nothing found is an empty list", () => {
    expect(searchSettings("").length).toBe(SETTINGS.length);
    expect(searchSettings("archive").map((d) => d.id)).toEqual(["auto-archive"]);
    expect(searchSettings("PROXY").map((d) => d.id)).toContain("proxy");
    expect(searchSettings("api key").map((d) => d.id)).toEqual(["accounts"]);
    // A section's title finds its rows.
    expect(searchSettings("notifications").map((d) => d.id)).toEqual(["notify"]);
    expect(searchSettings("question default").map((d) => d.id)).toEqual(["ask-default"]);
    expect(searchSettings("zebra quantum")).toEqual([]);
    expect(sectionsOf(searchSettings("proxy")).map((s) => s.id)).toEqual(["network"]);
  });

  it("which value wins for a project: the stricter one", () => {
    expect(winsWords(true, true, "Shop")).toEqual({ on: true, words: "On for Shop: it follows the general switch." });
    expect(winsWords(true, false, "Shop")).toEqual({ on: false, words: "Off for Shop: this project's own switch wins over the general one." });
    expect(winsWords(false, true, "Shop")).toEqual({ on: false, words: "Off for Shop: the general switch is off, and it wins over every project." });
    expect(winsWords(false, false, "Shop").on).toBe(false);
  });
});
