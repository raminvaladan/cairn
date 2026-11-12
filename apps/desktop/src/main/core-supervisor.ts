/**
 * Starts the core as a utility process, talks to it, and restarts it with backoff when it dies (brief §3.2).
 * The window never closes because of the core: callers see a status change and failed pings, nothing more.
 *
 * Electron is reached only through the `fork` function passed in, so this file is unit-tested under plain Node.
 */
import { randomUUID } from "node:crypto";
import {
  CoreToMain,
  PROTOCOL_VERSION,
  issueSummary,
  type CoreInfo,
  type CoreStatus,
  type MainToCore,
  type PingResult,
  type SqliteProbeResult,
  type ThemeChoice,
} from "@cairn/protocol";
import type { Logger } from "@cairn/logging";

/** The slice of Electron's UtilityProcess the supervisor uses. */
export interface CoreChild {
  readonly pid: number | undefined;
  postMessage(message: MainToCore): void;
  on(event: "message", listener: (message: unknown) => void): unknown;
  on(event: "exit", listener: (code: number) => void): unknown;
  kill(): boolean;
}

export interface SupervisorOptions {
  fork: () => CoreChild;
  log: Logger;
  /** First restart delay; doubles per consecutive crash up to `maxBackoffMs`. */
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** A core that stays up this long resets the backoff. */
  stableAfterMs?: number;
  requestTimeoutMs?: number;
  now?: () => number;
}

interface Pending {
  resolve: (message: CoreToMain) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CoreSupervisor {
  private child: CoreChild | undefined;
  private status: CoreStatus = { v: PROTOCOL_VERSION, state: "starting", restarts: 0 };
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(s: CoreStatus) => void>();
  private consecutiveCrashes = 0;
  private startedAt = 0;
  private restartTimer: ReturnType<typeof setTimeout> | undefined;
  private stopping = false;
  private readonly opts: Required<Omit<SupervisorOptions, "fork" | "log">> & Pick<SupervisorOptions, "fork" | "log">;

  constructor(options: SupervisorOptions) {
    this.opts = {
      baseBackoffMs: 250,
      maxBackoffMs: 10_000,
      stableAfterMs: 30_000,
      requestTimeoutMs: 10_000,
      now: () => Date.now(),
      ...options,
    };
  }

  getStatus(): CoreStatus {
    return this.status;
  }

  onStatus(listener: (s: CoreStatus) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    this.stopping = false;
    this.spawn();
  }

  /** Stops the core for good (app quit). No restart follows. */
  stop(): void {
    this.stopping = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.failPending("The app is closing.");
    this.child?.kill();
    this.child = undefined;
    this.setStatus({ v: PROTOCOL_VERSION, state: "stopped", restarts: this.status.restarts });
  }

  async ping(): Promise<PingResult> {
    if (this.status.state !== "ready") {
      return { v: PROTOCOL_VERSION, ok: false, error: this.status.detail ?? `The core is ${this.status.state}.` };
    }
    const started = performance.now();
    try {
      const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "ping", id, sentAt: Date.now() }));
      if (reply.kind !== "pong") return { v: PROTOCOL_VERSION, ok: false, error: "The core answered with something else." };
      return { v: PROTOCOL_VERSION, ok: true, coreRoundTripMs: performance.now() - started, core: reply.core };
    } catch (error) {
      return { v: PROTOCOL_VERSION, ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async probeSqlite(dir: string): Promise<SqliteProbeResult> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "diag.sqlite", id, dir }));
    if (reply.kind !== "diag.sqlite.result") throw new Error("The core answered with something else.");
    return reply.result;
  }

  /** Store a secret in the core's secure storage, encrypted with the master key `keyHex` (brief §3.5). */
  async setSecret(dir: string, keyHex: string, name: string, value: string): Promise<void> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "diag.secret.set", id, dir, keyHex, name, value }));
    if (reply.kind !== "diag.secret.result") throw new Error("The core answered with something else.");
  }

  /** Read a secret back from the core's secure storage. */
  async getSecret(dir: string, keyHex: string, name: string): Promise<{ found: boolean; value?: string }> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "diag.secret.get", id, dir, keyHex, name }));
    if (reply.kind !== "diag.secret.result") throw new Error("The core answered with something else.");
    return { found: reply.found, ...(reply.value !== undefined ? { value: reply.value } : {}) };
  }

  /** The theme choice stored in the data directory's settings (P2b). */
  async getTheme(dir: string): Promise<ThemeChoice> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "settings.theme.get", id, dir }));
    if (reply.kind !== "settings.theme.result") throw new Error("The core answered with something else.");
    return reply.theme;
  }

  /** Stores a theme choice; resolves with the choice the core now holds. */
  async setTheme(dir: string, theme: ThemeChoice): Promise<ThemeChoice> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "settings.theme.set", id, dir, theme }));
    if (reply.kind !== "settings.theme.result") throw new Error("The core answered with something else.");
    return reply.theme;
  }

  /** Resolves once the core is ready, or rejects after `ms` (bounded: a caller never waits on a core that is down). */
  whenReady(ms: number): Promise<void> {
    if (this.status.state === "ready") return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(listener);
        reject(new Error(`The core was not ready within ${ms} ms.`));
      }, ms);
      const listener = (status: CoreStatus) => {
        if (status.state !== "ready") return;
        clearTimeout(timer);
        this.listeners.delete(listener);
        resolve();
      };
      this.listeners.add(listener);
    });
  }

  /** Where a message from the core enters main. Exposed for tests; never throws. */
  receive(raw: unknown): void {
    const parsed = CoreToMain.safeParse(raw);
    if (!parsed.success) {
      this.opts.log.warn("rejected invalid message", { boundary: "core→main", issues: issueSummary(parsed.error) });
      return;
    }
    const msg = parsed.data;
    if (msg.kind === "hello") {
      this.startedAt = this.opts.now();
      this.opts.log.info("core ready", { ...msg.core });
      this.setStatus({ v: PROTOCOL_VERSION, state: "ready", restarts: this.status.restarts, core: msg.core });
      return;
    }
    const replyTo = msg.replyTo;
    const waiting = replyTo ? this.pending.get(replyTo) : undefined;
    if (!replyTo || !waiting) {
      if (msg.kind === "error") this.opts.log.warn("core reported an error", { code: msg.code, message: msg.message });
      return;
    }
    this.pending.delete(replyTo);
    clearTimeout(waiting.timer);
    if (msg.kind === "error") waiting.reject(new Error(msg.message));
    else waiting.resolve(msg);
  }

  private request(make: (id: string) => MainToCore): Promise<CoreToMain> {
    const child = this.child;
    if (!child || this.status.state !== "ready") return Promise.reject(new Error(`The core is ${this.status.state}.`));
    const id = randomUUID().replace(/-/g, "");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The core did not answer within ${this.opts.requestTimeoutMs} ms.`));
      }, this.opts.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      child.postMessage(make(id));
    });
  }

  private spawn(): void {
    let child: CoreChild;
    try {
      child = this.opts.fork();
    } catch (error) {
      this.opts.log.error("could not start the core", { error });
      this.onExit(-1);
      return;
    }
    this.child = child;
    this.opts.log.info("core starting", { pid: child.pid, restarts: this.status.restarts });
    child.on("message", (m) => {
      if (this.child === child) this.receive(m);
    });
    child.on("exit", (code) => {
      if (this.child === child) this.onExit(code);
    });
  }

  private onExit(code: number): void {
    this.child = undefined;
    this.failPending("The core stopped before it answered.");
    if (this.stopping) return;
    const lived = this.startedAt ? this.opts.now() - this.startedAt : 0;
    this.consecutiveCrashes = lived >= this.opts.stableAfterMs ? 1 : this.consecutiveCrashes + 1;
    this.startedAt = 0;
    const delay = Math.min(this.opts.baseBackoffMs * 2 ** (this.consecutiveCrashes - 1), this.opts.maxBackoffMs);
    this.opts.log.warn("core exited; restarting", { code, delayMs: delay, consecutiveCrashes: this.consecutiveCrashes });
    this.setStatus({
      v: PROTOCOL_VERSION,
      state: "restarting",
      restarts: this.status.restarts,
      detail: "The core stopped. Restarting it.",
    });
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      this.setStatus({ v: PROTOCOL_VERSION, state: "starting", restarts: this.status.restarts + 1 });
      this.spawn();
    }, delay);
  }

  private failPending(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  private setStatus(status: CoreStatus): void {
    this.status = status;
    for (const l of this.listeners) l(status);
  }
}

export type { CoreInfo };
