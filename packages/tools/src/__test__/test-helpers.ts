/**
 * Test helpers for the tools package (not part of the build; `__test__` is excluded). They build a {@link ToolServices}
 * and a {@link ToolContext} so a tool can be called directly, with a real content-addressed backup store on disk.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detectShell } from "../shell.js";
import type { ToolContext, ToolServices } from "../tool.js";

/** A minimal content-addressed store with the same shape the core injects (matches @cairn/db's BackupStore). */
export class MemBackupStore {
  readonly #byHash = new Map<string, Uint8Array>();
  constructor(readonly root?: string) {
    if (root) mkdirSync(root, { recursive: true });
  }
  put(bytes: Uint8Array): { hash: string; bytes: number; existed: boolean } {
    const hash = createHash("sha256").update(bytes).digest("hex");
    const existed = this.#byHash.has(hash) || (this.root ? existsSync(this.#path(hash)) : false);
    if (!existed) {
      this.#byHash.set(hash, Uint8Array.from(bytes));
      if (this.root) {
        mkdirSync(join(this.root, hash.slice(0, 2)), { recursive: true });
        const tmp = `${this.#path(hash)}.tmp`;
        writeFileSync(tmp, bytes);
        renameSync(tmp, this.#path(hash));
      }
    }
    return { hash, bytes: bytes.length, existed };
  }
  get(hash: string): Uint8Array {
    const mem = this.#byHash.get(hash);
    if (mem) return mem;
    if (this.root) return readFileSync(this.#path(hash));
    throw new Error(`no backup ${hash}`);
  }
  #path(hash: string): string {
    return join(this.root as string, hash.slice(0, 2), hash);
  }
}

export function makeServices(roots: string[], over: Partial<ToolServices> = {}): ToolServices {
  const store = new MemBackupStore();
  return {
    roots,
    cwd: roots[0] ?? process.cwd(),
    backup: (bytes) => store.put(bytes),
    shell: detectShell(),
    commandEnv: {},
    allowPrivateNetwork: false,
    ...over,
  };
}

export function toolCtx(services: ToolServices, over: Partial<ToolContext> = {}): ToolContext {
  return {
    sessionId: "test-session",
    callId: "call_1",
    signal: new AbortController().signal,
    taskList: [],
    storedOutput: () => undefined,
    services,
    ...over,
  };
}
