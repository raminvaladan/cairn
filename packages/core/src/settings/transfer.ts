/**
 * ST1 (Ramin's item 30): export the person's settings to a file and import them on another computer. Only the
 * choices listed here travel, by allowlist: never a key, a token, a password, a sign-in, an account, an MCP server
 * (its headers can hold a token), a pinned session or anything Cairn keeps for itself. Every value is checked on the
 * way in against the same bounds the window's controls have, so a file can never make Cairn looser than its own rule
 * (item 20): "4 criteria" cannot become 9, a project's switch can only be turned off. The file is scanned for anything
 * secret-shaped before it is given out, and refused if one is found.
 *
 * A project's choices are filed under its folder's path (an environment's id differs between computers) and applied to
 * the environment here whose folders include that path.
 */
import { z } from "zod";
import type { OpenedDatabase } from "@cairn/db";
import { SettingsService, assertNoSecret } from "@cairn/db";
import { NetworkSettings, OrchestraSetting, SETTINGS_FILE_KIND, SettingsFile, ThemeChoice } from "@cairn/protocol";

export interface Entry {
  /** The stored key; also its name in the file. */
  key: string;
  schema: z.ZodType;
}

const bool = z.boolean();

/** The general settings that travel. The key is the stored one; meaning is unchanged from where each was built. */
export const GENERAL_ENTRIES: readonly Entry[] = [
  { key: "appearance.theme", schema: ThemeChoice },
  { key: "learning.mode", schema: bool },
  { key: "notify.workEnded", schema: bool },
  { key: "orchestra.mode", schema: OrchestraSetting },
  { key: "power.keepAwake", schema: bool },
  { key: "contract.wait", schema: z.enum(["auto", "always"]) },
  { key: "models.autoReplace", schema: bool },
  { key: "checker.mode", schema: z.enum(["large", "always"]) },
  { key: "ask.defaultMinutes", schema: z.number().int().min(0).max(1440) },
  { key: "ask.noAssumptions", schema: bool },
  { key: "ask.stopsWork", schema: bool },
  { key: "verify.noProgressRounds", schema: z.number().int().min(2).max(20) },
  { key: "sessions.autoArchiveDays", schema: z.number().int().min(0).max(3650) },
  { key: "contract.large.criteria", schema: z.number().int().min(1).max(4) },
  { key: "contract.large.words", schema: z.number().int().min(1).max(80) },
  { key: "contract.large.files", schema: z.number().int().min(1).max(5) },
  { key: "memory.enabled", schema: bool },
  { key: "knowing.enabled", schema: bool },
  { key: "upfork.knowledge.enabled", schema: bool },
  { key: "network.settings", schema: NetworkSettings },
];

/**
 * The per-project switches: each stored as `{ [environmentId]: false }` (off for that project), so a project's value
 * can only be "off" (the stricter one, which wins over the general switch).
 */
export const PROJECT_ENTRIES: readonly { key: string; stored: string }[] = [
  { key: "memory", stored: "memory.projects" },
  { key: "knowing", stored: "knowing.projects" },
  { key: "knowledge", stored: "upfork.knowledge.projects" },
  { key: "lessons", stored: "upfork.lessons.projects" },
];

function offMap(value: unknown): Record<string, boolean> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, boolean>) : {};
}

export function exportSettings(opened: OpenedDatabase, now: () => Date = () => new Date()): SettingsFile {
  const settings = new SettingsService(opened.db);
  const general: Record<string, unknown> = {};
  for (const e of GENERAL_ENTRIES) {
    const v = settings.get(e.key);
    if (v !== undefined && e.schema.safeParse(v).success) general[e.key] = v;
  }
  const projects: SettingsFile["projects"] = [];
  for (const env of opened.repos.environments.list()) {
    const folder = opened.repos.environments.folders(env.id).find((f) => !f.worktree)?.path;
    if (!folder) continue;
    const own: Record<string, unknown> = {};
    for (const p of PROJECT_ENTRIES) if (offMap(settings.get(p.stored))[env.id] === false) own[p.key] = false;
    if (Object.keys(own).length > 0) projects.push({ folder, name: env.name.slice(0, 200), settings: own });
  }
  const file: SettingsFile = { kind: SETTINGS_FILE_KIND, version: 1, exportedAt: now().toISOString(), general, projects };
  // Defence in depth: nothing above reads a secret, and the file is refused if anything in it looks like one.
  assertNoSecret("the settings file", file);
  return SettingsFile.parse(file);
}

const samePath = (a: string, b: string): boolean => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

export interface ImportReport {
  applied: string[];
  refused: { key: string; why: string }[];
}

/** Applies a settings file: each value checked, each refusal said in plain words. Nothing is applied from a file that is not one. */
export function importSettings(opened: OpenedDatabase, input: unknown): ImportReport {
  const parsed = SettingsFile.safeParse(input);
  if (!parsed.success) throw new Error("This is not a Cairn settings file (or it is from a newer Cairn), so nothing was changed.");
  const file = parsed.data;
  const settings = new SettingsService(opened.db);
  const report: ImportReport = { applied: [], refused: [] };
  for (const [key, value] of Object.entries(file.general)) {
    const entry = GENERAL_ENTRIES.find((e) => e.key === key);
    if (!entry) {
      report.refused.push({ key, why: "Not a setting Cairn imports. Keys, sign-ins and accounts never travel in this file." });
      continue;
    }
    const ok = entry.schema.safeParse(value);
    if (!ok.success) {
      report.refused.push({ key, why: "Its value is outside what this setting allows here, so Cairn kept its own." });
      continue;
    }
    settings.set(key, ok.data);
    report.applied.push(key);
  }
  const envs = opened.repos.environments.list().map((e) => ({ id: e.id, folders: opened.repos.environments.folders(e.id).map((f) => f.path) }));
  for (const p of file.projects) {
    const env = envs.find((e) => e.folders.some((f) => samePath(f, p.folder)));
    for (const [key, value] of Object.entries(p.settings)) {
      const name = `${p.folder} · ${key}`;
      const entry = PROJECT_ENTRIES.find((e) => e.key === key);
      if (!entry) {
        report.refused.push({ key: name, why: "Not a project setting Cairn imports." });
        continue;
      }
      if (!env) {
        report.refused.push({ key: name, why: "No project here has this folder, so it was not applied. Open the folder in Cairn, then import again." });
        continue;
      }
      if (value !== false) {
        report.refused.push({ key: name, why: "A project's switch can only be turned off here; on is the general switch." });
        continue;
      }
      settings.set(entry.stored, { ...offMap(settings.get(entry.stored)), [env.id]: false });
      report.applied.push(name);
    }
  }
  return report;
}
