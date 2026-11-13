/**
 * The Changes tab (P8): every file the session changed, from how it was before the session's first change of it (the
 * backup Guard 2 took) to how it is on disk now, as hunks; and reverting a whole file or one hunk back to that
 * starting point. Reverts are computed on lines that keep their line endings (`@cairn/tools` line-diff), so reverting
 * every hunk of a file gives back the exact bytes, and a whole-file revert writes the backup's bytes as they are.
 *
 * The aggregate is per file, across steps: three edits of one file are one diff, which is what the person reviews.
 */
import { readFileSync } from "node:fs";
import type { BackupStore } from "@cairn/db";
import { sha256Hex } from "@cairn/db";
import type { FileChange, StoredEvent } from "@cairn/protocol";
import { Confiner, LINE_DIFF_LIMITS, editScript, hunksOf, isBinaryBytes, revertHunk, splitLinesKeepEol, type LineOp } from "@cairn/tools";

export const EMPTY_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

export interface ChangedFile {
  path: string;
  /** The hash before the session's first change of it (null: it did not exist). */
  baseHash: string | null;
  steps: number;
  lastAfterHash: string;
}

/** Files changed in the session, in the order first changed. */
export function changedFiles(events: readonly StoredEvent[]): ChangedFile[] {
  const out = new Map<string, ChangedFile>();
  for (const e of events) {
    if (e.type !== "file.changed") continue;
    const f = out.get(e.payload.path);
    if (f) out.set(e.payload.path, { ...f, steps: f.steps + (e.turnId !== null ? 1 : 0), lastAfterHash: e.payload.afterHash });
    else out.set(e.payload.path, { path: e.payload.path, baseHash: e.payload.beforeHash, steps: e.turnId !== null ? 1 : 0, lastAfterHash: e.payload.afterHash });
  }
  return [...out.values()];
}

export interface FileState {
  base: Uint8Array | null | undefined;
  current: Uint8Array | null;
  currentHash: string | null;
  real: string | undefined;
}

/** Reads a file's base (from the backup store) and current bytes (from disk, confined). `base` undefined: blob missing. */
export function fileState(f: ChangedFile, roots: readonly string[], backups: BackupStore | undefined): FileState {
  let base: Uint8Array | null | undefined = null;
  if (f.baseHash !== null) {
    if (f.baseHash === EMPTY_HASH) base = new Uint8Array(0);
    else {
      try {
        base = backups?.get(f.baseHash);
      } catch {
        base = undefined;
      }
    }
  }
  const resolved = new Confiner(roots).resolve(f.path);
  if (!resolved.ok) return { base, current: null, currentHash: null, real: undefined };
  let current: Uint8Array | null = null;
  if (resolved.existed) {
    try {
      current = readFileSync(resolved.real);
    } catch {
      current = null;
    }
  }
  return { base, current, currentHash: current ? sha256Hex(current) : null, real: resolved.real };
}

const dec = new TextDecoder("utf-8", { fatal: true });
function text(bytes: Uint8Array | null): string | undefined {
  if (!bytes) return "";
  if (isBinaryBytes(bytes)) return undefined;
  // A BOM is kept as a character so bytes round-trip (TextDecoder would strip it silently, LESSONS P6.3).
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    return (bom ? "﻿" : "") + dec.decode(bom ? bytes.subarray(3) : bytes);
  } catch {
    return undefined;
  }
}

export function encodeText(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, "utf8"));
}

/** The line-level script from base to current, or a note saying why there is none. */
export function scriptOf(state: FileState): { ops: LineOp[] } | { note: string } {
  if (state.base === undefined) return { note: "The contents from before this session are no longer available." };
  const a = text(state.base);
  const b = text(state.current);
  if (a === undefined || b === undefined) return { note: "A binary file: no line diff is shown." };
  const al = splitLinesKeepEol(a);
  const bl = splitLinesKeepEol(b);
  if (al.length > LINE_DIFF_LIMITS.lines || bl.length > LINE_DIFF_LIMITS.lines) return { note: "Too large to show as a line diff." };
  const ops = editScript(al, bl);
  if (!ops) return { note: "Too many changes to show as a line diff." };
  return { ops };
}

export function fileChange(f: ChangedFile, state: FileState): FileChange {
  const status: FileChange["status"] =
    state.currentHash === f.baseHash
      ? "unchanged"
      : f.baseHash === null
        ? "added"
        : state.current === null
          ? "deleted"
          : "modified";
  const base = { path: f.path, status, currentHash: state.currentHash, steps: f.steps };
  if (status === "unchanged") return { ...base, added: 0, removed: 0, hunks: [] };
  const s = scriptOf(state);
  if ("note" in s) return { ...base, added: 0, removed: 0, hunks: [], note: s.note };
  const hunks = hunksOf(s.ops).map((h) => ({ index: h.index, header: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, lines: h.lines }));
  let added = 0;
  let removed = 0;
  for (const o of s.ops) {
    if (o.kind === "+") added++;
    else if (o.kind === "-") removed++;
  }
  return { ...base, added, removed, hunks };
}

/** The bytes a revert writes: the whole base (null: delete the file), or the current file with one hunk put back. */
export function revertTarget(state: FileState, hunk: number | undefined): Uint8Array | null {
  if (hunk === undefined) {
    if (state.base === undefined) throw new Error("The contents from before this session are no longer available, so this file cannot be reverted.");
    return state.base;
  }
  const s = scriptOf(state);
  if ("note" in s) throw new Error(`This file cannot be reverted by hunk: ${s.note}`);
  const h = hunksOf(s.ops)[hunk];
  if (!h) throw new Error("That hunk is no longer in the file. Refresh the Changes tab and try again.");
  return encodeText(revertHunk(s.ops, h));
}
