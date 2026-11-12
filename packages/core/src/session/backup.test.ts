/**
 * Proof — Guard 2 (a backup before every write) and rewind (brief §5.6.2, D-P3-06). Every write tool backs up the
 * file's bytes before it changes them, and rewind restores those bytes **exactly** — proven by hashing before and
 * after for text, binary, empty, large and non-ASCII-named files, across edits, overwrites, new files and the
 * deletion a rewind performs on a file that did not exist before.
 *
 * This runs at the core level because it uses the real content-addressed {@link BackupStore} of `@cairn/db` and the
 * real {@link rewindToSeq}; the write tools come from `@cairn/tools`. It drives the tools directly and mirrors what the
 * loop records (a `file.backup.taken` then a `file.changed` per write), so the events rewind reads are the real ones.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackupStore } from "@cairn/db";
import type { StoredEvent } from "@cairn/protocol";
import { detectShell, editFileTool, writeFileTool, type BackupTaken, type FileEffect, type ToolContext, type ToolServices } from "@cairn/tools";
import { rewindToSeq } from "./rewind.js";

const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

let base: string;
let root: string;
let store: BackupStore;
let services: ToolServices;
let seq: number;
let events: StoredEvent[];

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "cairn-backup-"));
  root = join(base, "project");
  mkdirSync(root, { recursive: true });
  store = new BackupStore(join(base, "backups"));
  services = { roots: [root], cwd: root, backup: (bytes) => store.put(bytes), shell: detectShell(), commandEnv: {}, allowPrivateNetwork: false };
  seq = 0;
  events = [];
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function ctx(): ToolContext {
  return { sessionId: "s", callId: `call_${seq}`, signal: new AbortController().signal, taskList: [], storedOutput: () => undefined, services };
}

/** Record a write the way the loop does: a `file.backup.taken` then a `file.changed`, each with a growing seq. */
function record(backups: BackupTaken[], effects: FileEffect[]): void {
  const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  for (const b of backups) events.push({ seq: ++seq, type: "file.backup.taken", payload: { path: b.path, hash: b.hash ?? EMPTY, bytes: b.bytes, existed: b.existed } } as unknown as StoredEvent);
  for (const f of effects) events.push({ seq: ++seq, type: "file.changed", payload: f } as unknown as StoredEvent);
}

async function write(path: string, content: string): Promise<void> {
  const out = (await writeFileTool.run({ path, content }, ctx())) as { ok: boolean; backups?: BackupTaken[]; fileEffects?: FileEffect[] };
  expect(out.ok).toBe(true);
  record(out.backups ?? [], out.fileEffects ?? []);
}

describe("Guard 2 — backup before every write, rewind restores bytes exactly", () => {
  it("every write produces a backup event before the file.changed it protects", async () => {
    await write(join(root, "a.txt"), "first\n");
    await write(join(root, "a.txt"), "second\n");
    const types = events.map((e) => e.type);
    // backup.taken then changed, twice.
    expect(types).toEqual(["file.backup.taken", "file.changed", "file.backup.taken", "file.changed"]);
    const firstBackupIdx = types.indexOf("file.backup.taken");
    const firstChangeIdx = types.indexOf("file.changed");
    expect(firstBackupIdx).toBeLessThan(firstChangeIdx);
  });

  it("restores text, binary, empty, large and non-ASCII-named files to the exact original bytes", async () => {
    const bytesByPath = new Map<string, Buffer>();
    const cases: { name: string; original: Buffer }[] = [
      { name: "text.txt", original: Buffer.from("line one\nline two\nمتن فارسی\n", "utf8") },
      { name: "binary.bin", original: Buffer.from([0, 1, 2, 255, 254, 0, 13, 10, 127, 200]) },
      { name: "empty.txt", original: Buffer.alloc(0) },
      { name: "large.txt", original: Buffer.from("x".repeat(1_500_000), "utf8") },
      { name: "فایل.txt", original: Buffer.from("محتوای غیرلاتین\n", "utf8") },
    ];
    // Create each file on disk with its original bytes (binary and empty cannot go through write_file's string input).
    for (const c of cases) {
      const p = join(root, c.name);
      writeFileSync(p, c.original);
      bytesByPath.set(p, c.original);
    }
    const checkpoint = seq; // rewind target: the state right here (originals on disk, not yet changed through tools)

    // Overwrite each through a tool so a backup of the original is taken.
    for (const c of cases) {
      const p = join(root, c.name);
      const before = readFileSync(p);
      const out = (await writeFileTool.run({ path: p, content: "CHANGED by the tool\n" }, ctx())) as { ok: boolean; backups?: BackupTaken[]; fileEffects?: FileEffect[] };
      expect(out.ok).toBe(true);
      // The backup holds the exact original bytes.
      const taken = out.backups?.[0];
      expect(taken?.hash).toBe(sha(before));
      expect(Buffer.from(store.get(taken?.hash as string))).toEqual(before);
      record(out.backups ?? [], out.fileEffects ?? []);
    }

    // Rewind to the checkpoint and compare bytes exactly.
    const result = rewindToSeq({ events, backups: store, roots: [root] }, checkpoint);
    expect(result.skipped).toEqual([]);
    for (const c of cases) {
      const p = join(root, c.name);
      expect(sha(readFileSync(p))).toBe(sha(c.original));
      expect(readFileSync(p)).toEqual(c.original);
    }
  });

  it("an edit keeps line endings and rewind undoes it byte-for-byte", async () => {
    const p = join(root, "crlf.ts");
    const original = Buffer.from("const a = 1;\r\nconst b = 2;\r\n", "utf8");
    writeFileSync(p, original);
    const checkpoint = seq;
    const out = (await editFileTool.run({ path: p, old: "const b = 2;", new: "const b = 3;" }, ctx())) as { ok: boolean; backups?: BackupTaken[]; fileEffects?: FileEffect[] };
    expect(out.ok).toBe(true);
    // CRLF kept.
    expect(readFileSync(p, "utf8")).toBe("const a = 1;\r\nconst b = 3;\r\n");
    record(out.backups ?? [], out.fileEffects ?? []);
    rewindToSeq({ events, backups: store, roots: [root] }, checkpoint);
    expect(readFileSync(p)).toEqual(original);
  });

  it("rewind deletes a file that did not exist before (a new file, and the 'deletion' case)", async () => {
    const p = join(root, "created.txt");
    const checkpoint = seq; // nothing exists yet
    await write(p, "brand new\n");
    expect(existsSync(p)).toBe(true);
    const result = rewindToSeq({ events, backups: store, roots: [root] }, checkpoint);
    expect(result.deleted).toContain("created.txt");
    expect(existsSync(p)).toBe(false);
  });
});
