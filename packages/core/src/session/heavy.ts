/**
 * SP1 (Ramin's policy item 21.5): one heavy job at a time across sessions. Two sessions' test suites, builds or
 * packaging running together each take longer and make each other's timings meaningless; the second one waits, and
 * its session says for what: "Waiting for <session>'s <command>, about N min left" (from 21.1's times).
 *
 * One queue per core process (every session of the running app, D-SP1-07), first come first served. Light commands are
 * never queued, nor background commands (a server would hold the queue forever). A wait ends when the holder ends or
 * the waiting session is stopped; it has no time limit, like the person's own wait for a colleague's build.
 */
import type { Expected } from "@cairn/tools";

export interface HeavyJob {
  sessionId: string;
  title: string;
  command: string;
  /** What it has taken here (21.1), so a waiter can be told how long is left. */
  expectedMs?: number | undefined;
}

export interface Holder extends HeavyJob {
  startedAt: number;
}

/** A command at least this long here is heavy whatever it is. */
export const HEAVY_EXPECTED_MS = 60_000;

const SCRIPT = /^(npm|pnpm|yarn|bun)\s+(run\s+)?(test|tests|e2e|build|compile|package|dist|test:[\w:.-]+|build:[\w:.-]+|e2e:[\w:.-]+)(\s|$)/i;
const RUNNER = /^(npx\s+(--no-install\s+)?)?(vitest|jest|mocha|playwright\s+test|electron-builder|webpack|vite\s+build|next\s+build|tsc\s+(-b|--build))(\s|$)|^(cargo|go|dotnet)\s+(build|test)(\s|$)|^(gradle|gradlew|mvn|make)(\s|$)/i;

/** Is this command heavy: a test run, a build or packaging, or anything that has taken a minute or more here? */
export function isHeavyCommand(command: string, expected?: Expected): boolean {
  const c = command.trim();
  if (expected && expected.ms >= HEAVY_EXPECTED_MS) return true;
  return SCRIPT.test(c) || RUNNER.test(c);
}

/** "about 3 min left", "about 40 s left", or undefined when Cairn has no time for it. */
export function leftMs(h: Holder, now: number): number | undefined {
  if (h.expectedMs === undefined) return undefined;
  return Math.max(0, h.expectedMs - (now - h.startedAt));
}

export class HeavyQueue {
  #holder: Holder | undefined;
  readonly #waiters: { job: HeavyJob; grant: (release: () => void) => void; onWait: (holder: Holder) => void }[] = [];
  readonly #now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.#now = now;
  }

  get holder(): Holder | undefined {
    return this.#holder;
  }

  get waiting(): number {
    return this.#waiters.length;
  }

  /**
   * Waits until no other heavy job runs, then holds the queue until the returned release is called (once). `onWait` is
   * told the holder each time the job has to wait behind a new one. Rejects if `signal` aborts while waiting.
   */
  acquire(job: HeavyJob, signal: AbortSignal, onWait: (holder: Holder) => void): Promise<() => void> {
    if (signal.aborted) return Promise.reject(new Error("stopped"));
    if (!this.#holder) return Promise.resolve(this.#hold(job));
    return new Promise((resolve, reject) => {
      const waiter = {
        job,
        grant: (release: () => void) => {
          signal.removeEventListener("abort", onAbort);
          resolve(release);
        },
        onWait,
      };
      const onAbort = (): void => {
        const i = this.#waiters.indexOf(waiter);
        if (i >= 0) this.#waiters.splice(i, 1);
        reject(new Error("stopped"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#waiters.push(waiter);
      onWait(this.#holder!);
    });
  }

  #hold(job: HeavyJob): () => void {
    const holder: Holder = { ...job, startedAt: this.#now() };
    this.#holder = holder;
    let released = false;
    return () => {
      if (released || this.#holder !== holder) return;
      released = true;
      this.#holder = undefined;
      const next = this.#waiters.shift();
      if (!next) return;
      const release = this.#hold(next.job);
      // Everyone still behind is now waiting for the new holder.
      for (const w of this.#waiters) w.onWait(this.#holder!);
      next.grant(release);
    };
  }
}
