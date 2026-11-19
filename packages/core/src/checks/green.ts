/**
 * SP1 (item 21.6): which checks passed on which state of the project (D-SP1-08). A setting per environment, like the
 * confirmed checks (D-P8-02): it belongs to the project, not to one session. Each command keeps its last green state's
 * fingerprint (a hash, nothing of the files' content), when, and the counts it reported, so a check that is not run
 * again still shows what it last proved. Forgetting it (the person's "run it next time") makes every check run again.
 */
import { SettingsService, type OpenedDatabase } from "@cairn/db";
import { normaliseCommand } from "@cairn/tools";

export interface Green {
  fp: string;
  at: string;
  counts: { passed: number; failed: number; skipped: number };
  unit?: "tests" | "errors" | "problems";
  countsFound: boolean;
}

const key = (environmentId: string): string => `checks.green.${environmentId}`;
const MAX = 32;

function all(opened: OpenedDatabase, environmentId: string): Record<string, Green> {
  const raw = new SettingsService(opened.db).get(key(environmentId));
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, Green>) : {};
}

export function greenFor(opened: OpenedDatabase, environmentId: string, command: string): Green | undefined {
  const g = all(opened, environmentId)[normaliseCommand(command)];
  return g && typeof g.fp === "string" && typeof g.at === "string" ? g : undefined;
}

export function setGreen(opened: OpenedDatabase, environmentId: string, command: string, g: Green | undefined): void {
  const map = all(opened, environmentId);
  const k = normaliseCommand(command);
  if (g) map[k] = g;
  else delete map[k];
  const kept = Object.entries(map)
    .sort(([, a], [, b]) => (a.at < b.at ? 1 : -1))
    .slice(0, MAX);
  new SettingsService(opened.db).set(key(environmentId), Object.fromEntries(kept));
}

/** The person's "run it next time": every check of the project runs at its next round. Returns how many were forgotten. */
export function forgetGreen(opened: OpenedDatabase, environmentId: string): number {
  const n = Object.keys(all(opened, environmentId)).length;
  new SettingsService(opened.db).set(key(environmentId), {});
  return n;
}
