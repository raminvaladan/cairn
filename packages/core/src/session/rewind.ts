/**
 * Rewind (brief §5.6, Guard 2): return the project's files to their state at an earlier point in the session, using
 * the content-addressed backups taken before every write (D-P3-06). Driven by the event log — `file.backup.taken`
 * records the bytes (by hash) and whether the file existed before a change; `file.changed` records the change — so
 * rewind needs only the events and the backup store, and restores bytes exactly.
 *
 * To rewind to sequence `toSeq`: for every file changed after it, restore the file to how it was at `toSeq` — the
 * `beforeHash` of its first change after `toSeq` (and delete it if it did not exist then). Paths are confined before
 * anything is written or deleted (Guard 1), so a rewind can never touch a file outside the environment either.
 */
import { rmSync, writeFileSync } from "node:fs";
import type { BackupStore } from "@cairn/db";
import type { StoredEvent } from "@cairn/protocol";
import { Confiner } from "@cairn/tools";

export interface RewindInput {
  events: readonly StoredEvent[];
  backups: BackupStore;
  roots: readonly string[];
}

export interface RewindResult {
  restored: { path: string; hash: string }[];
  deleted: string[];
  /** Files that could not be restored (confinement refused the path, or a backup blob was missing). */
  skipped: { path: string; reason: string }[];
}

/** The SHA-256 of zero bytes, used as the backup hash of a file that did not exist before a change. */
const EMPTY_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export function rewindToSeq(input: RewindInput, toSeq: number): RewindResult {
  // For each path, the state it had at `toSeq`: the `beforeHash`/`existed` of the first change strictly after `toSeq`.
  const target = new Map<string, { beforeHash: string | null; existed: boolean }>();
  const backupExisted = new Map<string, boolean>(); // path → existed, from the matching file.backup.taken

  for (const e of input.events) {
    if (e.seq <= toSeq) continue;
    if (e.type === "file.backup.taken") {
      if (!backupExisted.has(e.payload.path)) backupExisted.set(e.payload.path, e.payload.existed);
    } else if (e.type === "file.changed") {
      if (!target.has(e.payload.path)) {
        target.set(e.payload.path, { beforeHash: e.payload.beforeHash, existed: backupExisted.get(e.payload.path) ?? e.payload.beforeHash !== null });
      }
    }
  }

  const confiner = new Confiner(input.roots);
  const result: RewindResult = { restored: [], deleted: [], skipped: [] };
  for (const [path, state] of target) {
    const resolved = confiner.resolve(path);
    if (!resolved.ok) {
      result.skipped.push({ path, reason: resolved.reason });
      continue;
    }
    if (!state.existed || state.beforeHash === null) {
      // It did not exist at `toSeq`: delete what is there now.
      try {
        rmSync(resolved.real, { force: true });
        result.deleted.push(path);
      } catch (error) {
        result.skipped.push({ path, reason: (error as Error).message });
      }
      continue;
    }
    try {
      // An empty file hashes to EMPTY_HASH; restore its bytes directly rather than relying on the store holding them.
      const bytes = state.beforeHash === EMPTY_HASH ? new Uint8Array(0) : input.backups.get(state.beforeHash);
      writeFileSync(resolved.real, bytes);
      result.restored.push({ path, hash: state.beforeHash });
    } catch (error) {
      result.skipped.push({ path, reason: (error as Error).message });
    }
  }
  return result;
}
