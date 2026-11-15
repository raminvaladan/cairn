/**
 * Where the indexer's work runs (M2, D-M2-03). In the app: a worker thread started from `indexer.js` beside the core's
 * bundle, only when there is work, ended {@link WORKER_IDLE_MS} after its last job, so the TypeScript compiler (about
 * 9 MB of JavaScript and the heap it builds) is never held by the idle core and the task's own thread is never blocked.
 * Without that file (tests, the CLI from source) or when the worker cannot start: in the core, loaded on first use and
 * yielding to the event loop between files. Which one ran is recorded and shown on the page.
 */
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import type { FileJob, FileResult } from "./process.js";

export const WORKER_IDLE_MS = 8_000;
const BATCH = 150;

export interface Indexer {
  run(root: string, files: readonly FileJob[], signal?: AbortSignal): Promise<FileResult[]>;
  readonly how: "worker" | "in-process";
  close(): void;
}

export class InProcessIndexer implements Indexer {
  readonly how = "in-process" as const;

  async run(root: string, files: readonly FileJob[], signal?: AbortSignal): Promise<FileResult[]> {
    const { processFile } = await import("./process.js");
    const out: FileResult[] = [];
    for (let i = 0; i < files.length; i++) {
      if (signal?.aborted) break;
      out.push(await processFile(root, files[i]!));
      // Yield to the task between files: the loop's own work goes first.
      if (i % 8 === 7) await new Promise<void>((r) => setImmediate(r));
    }
    return out;
  }

  close(): void {}
}

export class WorkerIndexer implements Indexer {
  readonly how = "worker" as const;
  readonly #path: string;
  #worker: Worker | undefined;
  #timer: NodeJS.Timeout | undefined;
  #next = 1;
  readonly #waiting = new Map<number, { resolve: (r: FileResult[]) => void; reject: (e: Error) => void }>();

  constructor(path: string) {
    this.#path = path;
  }

  #start(): Worker {
    if (this.#worker) return this.#worker;
    const w = new Worker(this.#path);
    // The worker never keeps the core alive by itself.
    w.unref();
    w.on("message", (m: { id: number; results: FileResult[] }) => {
      const p = this.#waiting.get(m.id);
      this.#waiting.delete(m.id);
      p?.resolve(m.results);
      this.#idle();
    });
    const fail = (error: Error): void => {
      for (const p of this.#waiting.values()) p.reject(error);
      this.#waiting.clear();
      this.#worker = undefined;
    };
    w.on("error", fail);
    w.on("exit", (code) => {
      if (this.#worker === w) fail(new Error(`the indexer's worker stopped (code ${code})`));
    });
    this.#worker = w;
    return w;
  }

  #idle(): void {
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#waiting.size > 0) return;
    this.#timer = setTimeout(() => this.close(), WORKER_IDLE_MS);
    this.#timer.unref();
  }

  async run(root: string, files: readonly FileJob[], signal?: AbortSignal): Promise<FileResult[]> {
    if (this.#timer) clearTimeout(this.#timer);
    const out: FileResult[] = [];
    for (let i = 0; i < files.length; i += BATCH) {
      if (signal?.aborted) break;
      const w = this.#start();
      const id = this.#next++;
      const batch = files.slice(i, i + BATCH);
      out.push(
        ...(await new Promise<FileResult[]>((resolve, reject) => {
          this.#waiting.set(id, { resolve, reject });
          w.postMessage({ id, root, files: batch });
        })),
      );
    }
    this.#idle();
    return out;
  }

  /** Ends the worker: everything it held is freed. A later job starts a new one. */
  close(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    const w = this.#worker;
    this.#worker = undefined;
    if (w) void w.terminate();
  }

  get alive(): boolean {
    return this.#worker !== undefined;
  }
}

/** A worker when its bundle is there, else the core itself; a worker that fails falls back for good, and says so. */
export class AutoIndexer implements Indexer {
  #inner: Indexer;
  readonly #onFallback: ((why: string) => void) | undefined;

  constructor(workerPath: string | undefined, onFallback?: (why: string) => void) {
    this.#inner = workerPath && existsSync(workerPath) ? new WorkerIndexer(workerPath) : new InProcessIndexer();
    this.#onFallback = onFallback;
  }

  get how(): "worker" | "in-process" {
    return this.#inner.how;
  }

  get workerAlive(): boolean {
    return this.#inner instanceof WorkerIndexer && this.#inner.alive;
  }

  async run(root: string, files: readonly FileJob[], signal?: AbortSignal): Promise<FileResult[]> {
    try {
      return await this.#inner.run(root, files, signal);
    } catch (error) {
      if (!(this.#inner instanceof WorkerIndexer)) throw error;
      this.#inner.close();
      this.#onFallback?.(error instanceof Error ? error.message : String(error));
      this.#inner = new InProcessIndexer();
      return this.#inner.run(root, files, signal);
    }
  }

  close(): void {
    this.#inner.close();
  }
}
