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
  type AccountView,
  type AddAccountInput,
  type AddAccountOutcome,
  type ConnectionReport,
  type NetworkSettings,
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
  /**
   * How long a provider request may take: adding a key, a connection test (slow links, retries). Longer than the
   * ordinary request timeout, still bounded.
   */
  providerTimeoutMs?: number;
  /** Resolves the system proxy for a URL, as Chromium's rule list (`"PROXY h:p; DIRECT"`). Main passes Electron's. */
  resolveProxy?: (url: string) => Promise<string>;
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
  private readonly opts: Required<Omit<SupervisorOptions, "fork" | "log" | "resolveProxy">> & Pick<SupervisorOptions, "fork" | "log" | "resolveProxy">;
  /** The master key of secure storage, given to each core once, right after its hello (D-P4-07). Never logged. */
  private masterKeyHex: string | undefined;

  constructor(options: SupervisorOptions) {
    this.opts = {
      baseBackoffMs: 250,
      maxBackoffMs: 10_000,
      stableAfterMs: 30_000,
      requestTimeoutMs: 10_000,
      providerTimeoutMs: 300_000,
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

  /**
   * Gives the core the master key of secure storage. Sent now if the core is up, and again (once) to every core that
   * starts later, before it is marked ready, so no request that needs a key can arrive first.
   */
  setMasterKey(keyHex: string): void {
    this.masterKeyHex = keyHex;
    if (this.child && this.status.state === "ready") this.sendUnlock(this.child);
  }

  private sendUnlock(child: CoreChild): void {
    if (!this.masterKeyHex) return;
    const id = randomUUID().replace(/-/g, "");
    // Fire and forget: the reply is an `ok` with no waiter; messages to the core are ordered, so it applies first.
    child.postMessage({ v: PROTOCOL_VERSION, kind: "secure.unlock", id, keyHex: this.masterKeyHex });
  }

  async listProviders(dir: string): Promise<AccountView[]> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "providers.list", id, dir }));
    if (reply.kind !== "providers.list.result") throw new Error("The core answered with something else.");
    return reply.accounts;
  }

  /** Adds a key (brief §4.3). `input.apiKey` goes to the core in this one message and is never logged here. */
  async addProvider(dir: string, input: AddAccountInput): Promise<AddAccountOutcome> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "providers.add", id, dir, input }), this.opts.providerTimeoutMs);
    if (reply.kind !== "providers.add.result") throw new Error("The core answered with something else.");
    return reply.outcome;
  }

  async testProvider(dir: string, accountId: string): Promise<ConnectionReport> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "providers.test", id, dir, accountId }), this.opts.providerTimeoutMs);
    if (reply.kind !== "providers.test.result") throw new Error("The core answered with something else.");
    return reply.report;
  }

  async setProviderModels(dir: string, accountId: string, modelKeys: string[]): Promise<void> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "providers.models.set", id, dir, accountId, modelKeys }));
    if (reply.kind !== "ok") throw new Error("The core answered with something else.");
  }

  async removeProvider(dir: string, accountId: string): Promise<void> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "providers.remove", id, dir, accountId }));
    if (reply.kind !== "ok") throw new Error("The core answered with something else.");
  }

  async getNetwork(dir: string): Promise<NetworkSettings> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "settings.network.get", id, dir }));
    if (reply.kind !== "settings.network.result") throw new Error("The core answered with something else.");
    return reply.settings;
  }

  async setNetwork(dir: string, settings: NetworkSettings): Promise<NetworkSettings> {
    const reply = await this.request((id) => ({ v: PROTOCOL_VERSION, kind: "settings.network.set", id, dir, settings }));
    if (reply.kind !== "settings.network.result") throw new Error("The core answered with something else.");
    return reply.settings;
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
      if (this.child) this.sendUnlock(this.child);
      this.opts.log.info("core ready", { ...msg.core });
      this.setStatus({ v: PROTOCOL_VERSION, state: "ready", restarts: this.status.restarts, core: msg.core });
      return;
    }
    if (msg.kind === "net.proxy.resolve") {
      this.answerProxy(msg.id, msg.url);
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

  /** The core asks for the system proxy of a URL; main answers with Chromium's rule list (DIRECT when it cannot). */
  private answerProxy(id: string, url: string): void {
    const child = this.child;
    const reply = (rules: string): void => {
      if (this.child === child) child?.postMessage({ v: PROTOCOL_VERSION, kind: "net.proxy.resolved", replyTo: id, rules: rules.slice(0, 2000) });
    };
    if (!this.opts.resolveProxy) return reply("DIRECT");
    this.opts.resolveProxy(url).then(reply, (error: unknown) => {
      this.opts.log.warn("system proxy could not be resolved; going direct", { error });
      reply("DIRECT");
    });
  }

  private request(make: (id: string) => MainToCore, timeoutMs = this.opts.requestTimeoutMs): Promise<CoreToMain> {
    const child = this.child;
    if (!child || this.status.state !== "ready") return Promise.reject(new Error(`The core is ${this.status.state}.`));
    const id = randomUUID().replace(/-/g, "");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`The core did not answer within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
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
