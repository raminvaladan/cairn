/**
 * Removing an environment's browser storage from disk (P11). Each environment's pane keeps its cookies, storage and
 * cache in its own partition folder, `Partitions/env-<id>` under the data folder (P10, B1). When the environment is
 * removed its pane is closed, its session's data is cleared through Electron, and then the folder itself is deleted.
 *
 * Chromium may still hold a file of that folder open for the rest of the run (Windows refuses to delete an open file),
 * so a folder that cannot be deleted now is written to a small list and deleted at the next start, before any pane
 * exists. Only folders named `env-…` directly inside `Partitions` are ever deleted.
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const PENDING = "pending-partition-removals.json";

/** The partition folder of an environment, if it is on disk (Chromium may change its case; compared without case). */
export function partitionFolder(userData: string, environmentId: string): string | undefined {
  const root = join(userData, "Partitions");
  if (!existsSync(root)) return undefined;
  const want = `env-${environmentId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64)}`.toLowerCase();
  const name = readdirSync(root).find((n) => n.toLowerCase() === want);
  return name ? join(root, name) : undefined;
}

function safeToDelete(userData: string, folder: string): boolean {
  return dirname(folder) === join(userData, "Partitions") && /^env-[A-Za-z0-9_-]+$/i.test(basename(folder));
}

function readPending(userData: string): string[] {
  try {
    const list = JSON.parse(readFileSync(join(userData, PENDING), "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writePending(userData: string, list: readonly string[]): void {
  const file = join(userData, PENDING);
  if (list.length === 0) rmSync(file, { force: true });
  else writeFileSync(file, JSON.stringify(list));
}

/** Deletes the folder now, or leaves it for the next start. Returns whether it is gone. */
export function removePartitionFolder(userData: string, folder: string): boolean {
  if (!safeToDelete(userData, folder)) return false;
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    // Held open by Chromium for this run: deleted at the next start.
  }
  if (!existsSync(folder)) return true;
  const pending = readPending(userData);
  if (!pending.includes(folder)) writePending(userData, [...pending, folder]);
  return false;
}

/** At start, before any pane: deletes the folders an earlier run could not. Returns how many went. */
export function removePendingPartitions(userData: string): number {
  const pending = readPending(userData);
  if (pending.length === 0) return 0;
  const left: string[] = [];
  let removed = 0;
  for (const folder of pending) {
    if (!safeToDelete(userData, folder)) continue;
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // try again next time
    }
    if (existsSync(folder)) left.push(folder);
    else removed++;
  }
  writePending(userData, left);
  return removed;
}
