/**
 * Staying alive (P14b; Ramin's decision of 2026-11-13, brief §4.5, §7.9). The core's one view of the network:
 *
 *  - two separate measurements, never mixed: **is there internet at all**, and **does this provider answer from here**;
 *  - the signals main passes on from the operating system (online, offline, a network change such as a VPN switched,
 *    the machine going to sleep and waking), which drop the connections of the calls in flight at once
 *    ({@link Connectivity.interrupt}) and wake every session that waits;
 *  - the waits themselves: a session whose path to the model is closed waits here, with no time limit, making a cheap
 *    check every few seconds with backoff (an HTTP request to the provider's base address with no key: no model call,
 *    no token), and goes on the moment the provider answers again.
 *
 * A check never sends a key and never calls a model. The internet check is made only when a provider does not answer,
 * to tell "no internet" from "this provider does not answer from here", against first-party addresses only.
 */
import type { Logger } from "@cairn/logging";
import type { ConnectionStatus, ProviderReach } from "@cairn/protocol";
import { send, type Route } from "@cairn/providers";

export type NetSignal = "online" | "offline" | "changed" | "suspend" | "resume";

/** What one check of a provider found. */
export interface ProbeResult {
  /** `answers`: an HTTP answer came back; `refuses`: it came back 403 or 451 (refused from here); `unreachable`: none. */
  state: "answers" | "refuses" | "unreachable";
  status?: number;
  /** A short technical code when unreachable (`ECONNREFUSED`, `ENOTFOUND`, `connect`…). */
  code?: string;
}

/** The time Cairn waits on: injectable, so a wait of hours is proved in milliseconds (no test sleeps for minutes). */
export interface Clock {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const timer = setTimeout(done, ms);
      timer.unref?.();
      function done(): void {
        signal.removeEventListener("abort", done);
        clearTimeout(timer);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    }),
};

export interface ProbeTarget {
  accountId: string;
  label: string;
  baseUrl: string;
  route: Route;
}

export interface ConnectivityOptions {
  log: Logger;
  /** Checks a provider (default: a GET of its base address, no key). */
  probe?: (target: ProbeTarget, signal: AbortSignal) => Promise<ProbeResult>;
  /** Checks the internet at all (default: {@link internetTargets}, first-party only). True when any answered. */
  internet?: (route: Route, signal: AbortSignal) => Promise<boolean>;
  /** First-party addresses the internet check may reach (default from `CAIRN_INTERNET_PROBE`, else upfork.dev). */
  internetTargets?: readonly string[];
  clock?: Clock;
  /** The waits' backoff: the first and the longest pause between checks. */
  backoff?: { firstMs: number; maxMs: number; refusedMaxMs: number };
  /** L1: the pauses before a request the provider turned away for want of capacity is sent again (D-L1-03). */
  busyBackoff?: { firstMs: number; maxMs: number };
  /** Told whenever the status changes (main shows it beside "Core running"). */
  onStatus?: (status: ConnectionStatus) => void;
  /**
   * When a sign-in an account depends on is known to end (the hook for UpFork's sign-in, P9). Provider keys have no
   * known end, so today nothing supplies it; the window warns before a long task when one ends soon.
   */
  signInEndsAt?: (accountId: string) => number | undefined;
}

/** Why a wait ended. */
export type WaitEnd = "path_open" | "network_changed" | "signed_in" | "woke" | "stopped";

export const DEFAULT_BACKOFF = { firstMs: 2_000, maxMs: 30_000, refusedMaxMs: 300_000 };
/** L1: 5 s, 8 s, 13 s, 20 s, 33 s, 52 s, then a minute, for as long as it takes (D-L1-03). */
export const DEFAULT_BUSY_BACKOFF = { firstMs: 5_000, maxMs: 60_000 };

export class Connectivity {
  readonly #o: ConnectivityOptions;
  readonly #clock: Clock;
  readonly #backoff: { firstMs: number; maxMs: number; refusedMaxMs: number };
  #change = new AbortController();
  #generation = 0;
  #osOnline: boolean | undefined;
  #asleep = false;
  #internet: ConnectionStatus["internet"] = "unknown";
  #internetWhy: string | undefined;
  readonly #providers = new Map<string, ProviderReach>();
  readonly #credentialGen = new Map<string, number>();
  /** Wakes every wait: a network signal, a sign-in, a check asked for. */
  #wake = new AbortController();
  #waiting = 0;
  #lastStatus = "";

  /**
   * L1: the pause before the `round`-th try of a request the provider turned away for want of capacity: growing by
   * 1.6 each round up to the longest, and never shorter than what the provider asked for (Retry-After).
   */
  busyPauseMs(round: number, retryAfterMs?: number): number {
    const b = this.#o.busyBackoff ?? DEFAULT_BUSY_BACKOFF;
    return Math.max(retryAfterMs ?? 0, Math.min(b.maxMs, Math.round(b.firstMs * 1.6 ** Math.max(0, round - 1))));
  }

  constructor(o: ConnectivityOptions) {
    this.#o = o;
    this.#clock = o.clock ?? realClock;
    this.#backoff = o.backoff ?? DEFAULT_BACKOFF;
  }

  /** The signal of the network as it is now: it aborts on the next change, dropping the calls that use it. */
  interrupt(): AbortSignal {
    return this.#change.signal;
  }

  /** The clock's now (the waits are measured with it). */
  now(): number {
    return this.#clock.now();
  }

  get generation(): number {
    return this.#generation;
  }

  /** A signal from the operating system, through main. */
  signal(kind: NetSignal): void {
    this.#o.log.info("network signal", { kind, generation: this.#generation });
    if (kind === "suspend") {
      // The machine is going to sleep: whatever is in flight dies with the network; the wake says go on.
      this.#asleep = true;
      this.#publish();
      return;
    }
    if (kind === "offline") {
      this.#osOnline = false;
      this.#internet = "down";
      this.#internetWhy = "Windows reports no network connection.";
      for (const [id, p] of this.#providers) this.#providers.set(id, { ...p, state: "unknown" });
      this.#publish();
      return;
    }
    if (kind === "online") this.#osOnline = true;
    if (kind === "resume") this.#asleep = false;
    // online, changed, resume: a new network. Old connections are dead or go the old way: drop them, wake the waits.
    this.#networkChanged();
  }

  #networkChanged(): void {
    this.#generation++;
    const old = this.#change;
    this.#change = new AbortController();
    old.abort();
    this.#wakeAll();
    this.#publish();
  }

  #wakeAll(): void {
    const old = this.#wake;
    this.#wake = new AbortController();
    old.abort();
  }

  /** The person asked for a check now: every waiting session checks at once (from the shortest pause). */
  nudge(): void {
    this.#wakeAll();
  }

  /** The key or sign-in of an account changed (a key entered again; later, UpFork's sign-in): its waits go on. */
  credentialsChanged(accountId: string): void {
    this.#credentialGen.set(accountId, (this.#credentialGen.get(accountId) ?? 0) + 1);
    this.#wakeAll();
  }

  /** What a real model call found: it answered (the path is open), or it failed. Keeps the indicator true for free. */
  report(target: Pick<ProbeTarget, "accountId" | "label">, outcome: { ok: true } | { ok: false; state: ProbeResult["state"]; status?: number; code?: string }): void {
    if (outcome.ok) {
      this.#providers.set(target.accountId, { accountId: target.accountId, label: target.label, state: "answers", checkedAt: this.#clock.now() });
      this.#internet = "up";
      this.#internetWhy = undefined;
    } else {
      this.#providers.set(target.accountId, {
        accountId: target.accountId,
        label: target.label,
        state: outcome.state,
        ...(outcome.status !== undefined ? { status: outcome.status } : {}),
        ...(outcome.code !== undefined ? { code: outcome.code } : {}),
        checkedAt: this.#clock.now(),
      });
      if (outcome.state === "refuses") {
        this.#internet = "up";
        this.#internetWhy = undefined;
      }
    }
    this.#publish();
  }

  /** Checks a provider now, and the internet when the provider does not answer. Cheap: no key, no model, no token. */
  async check(target: ProbeTarget, signal?: AbortSignal): Promise<ProbeResult> {
    const s = signal ?? new AbortController().signal;
    const result = await (this.#o.probe ?? defaultProbe)(target, s).catch((): ProbeResult => ({ state: "unreachable", code: "probe_failed" }));
    this.#providers.set(target.accountId, {
      accountId: target.accountId,
      label: target.label,
      state: result.state,
      ...(result.status !== undefined ? { status: result.status } : {}),
      ...(result.code !== undefined ? { code: result.code } : {}),
      checkedAt: this.#clock.now(),
    });
    if (result.state !== "unreachable") {
      this.#internet = "up";
      this.#internetWhy = undefined;
    } else if (this.#osOnline === false) {
      this.#internet = "down";
      this.#internetWhy = "Windows reports no network connection.";
    } else {
      const up = await (this.#o.internet ?? ((route, sig) => defaultInternet(this.#o.internetTargets ?? internetTargets(), route, sig)))(target.route, s).catch(() => false);
      this.#internet = up ? "up" : "down";
      this.#internetWhy = up ? undefined : `Neither ${target.label} nor Cairn's own address answered, so Cairn takes it that there is no internet; it cannot know for sure.`;
    }
    this.#publish();
    return result;
  }

  /**
   * Waits until the work can go on. `connection`: until the provider answers again (checks with backoff, no time
   * limit). `provider_refused`: until the network changes, or a slow check finds the provider no longer refusing.
   * `sign_in`: until the account's key or sign-in changes. Every wait ends at once when `signal` aborts (Stop).
   */
  async waitUntil(
    target: ProbeTarget,
    reason: "connection" | "provider_refused" | "sign_in" | "provider_busy",
    signal: AbortSignal,
    onCheck?: (r: ProbeResult) => void,
    pauseMs?: number,
  ): Promise<{ how: WaitEnd; checks: number }> {
    this.#waiting++;
    this.#publish();
    if (reason === "provider_busy") {
      // L1: the provider answers but has nothing to serve the request with now. Only the request itself can tell when
      // it has again (a keyless check would say "answers" at once), so this wait is one pause, after which the caller
      // sends the same request again; a network signal ends the pause early. The caller grows the pause.
      try {
        if (signal.aborted) return { how: "stopped", checks: 0 };
        await this.#nap(Math.max(0, pauseMs ?? this.#backoff.firstMs), signal);
        return signal.aborted ? { how: "stopped", checks: 0 } : { how: "path_open", checks: 0 };
      } finally {
        this.#waiting--;
        this.#publish();
      }
    }
    const startGen = this.#generation;
    const startCred = this.#credentialGen.get(target.accountId) ?? 0;
    let pause = this.#backoff.firstMs;
    let checks = 0;
    try {
      for (;;) {
        if (signal.aborted) return { how: "stopped", checks };
        if (reason === "sign_in") {
          if ((this.#credentialGen.get(target.accountId) ?? 0) !== startCred) return { how: "signed_in", checks };
          await this.#nap(24 * 3_600_000, signal);
          continue;
        }
        if (reason === "provider_refused" && this.#generation !== startGen) return { how: "network_changed", checks };
        // Asleep: nothing to check until the wake.
        if (this.#asleep) {
          await this.#nap(24 * 3_600_000, signal);
          if (!this.#asleep && !signal.aborted && reason === "connection") return { how: "woke", checks };
          continue;
        }
        const r = await this.check(target, signal);
        checks++;
        onCheck?.(r);
        if (reason === "connection" && r.state === "answers") return { how: "path_open", checks };
        if (reason === "connection" && r.state === "refuses") return { how: "path_open", checks }; // the request says why
        if (reason === "provider_refused" && r.state === "answers") return { how: "path_open", checks };
        const woke = await this.#nap(pause, signal);
        if (woke && reason === "connection" && !signal.aborted) {
          // A network signal: check again at once, from the shortest pause.
          pause = this.#backoff.firstMs;
          continue;
        }
        pause = Math.min(reason === "provider_refused" ? this.#backoff.refusedMaxMs : this.#backoff.maxMs, Math.round(pause * 1.6));
      }
    } finally {
      this.#waiting--;
      this.#publish();
    }
  }

  /** Sleeps up to `ms`, or until woken (true) or stopped. */
  async #nap(ms: number, signal: AbortSignal): Promise<boolean> {
    const wake = this.#wake.signal;
    const both = new AbortController();
    const stop = (): void => both.abort();
    wake.addEventListener("abort", stop, { once: true });
    signal.addEventListener("abort", stop, { once: true });
    try {
      await this.#clock.sleep(ms, both.signal);
    } finally {
      wake.removeEventListener("abort", stop);
      signal.removeEventListener("abort", stop);
    }
    return wake.aborted;
  }

  status(): ConnectionStatus {
    return {
      internet: this.#internet,
      ...(this.#internetWhy ? { internetWhy: this.#internetWhy } : {}),
      osOnline: this.#osOnline ?? null,
      asleep: this.#asleep,
      providers: [...this.#providers.values()].map((p) => {
        const ends = this.#o.signInEndsAt?.(p.accountId);
        return ends === undefined ? p : { ...p, signInEndsAt: ends };
      }),
      waiting: this.#waiting,
      generation: this.#generation,
    };
  }

  #publish(): void {
    const s = this.status();
    const key = JSON.stringify({ ...s, providers: s.providers.map((p) => ({ ...p, checkedAt: 0 })) });
    if (key === this.#lastStatus) return;
    this.#lastStatus = key;
    try {
      this.#o.onStatus?.(s);
    } catch (error) {
      this.#o.log.warn("a connection-status listener threw; ignored", { error });
    }
  }
}

/** First-party addresses for the internet check: `CAIRN_INTERNET_PROBE` (comma-separated URLs), else UpFork's. */
export function internetTargets(env: Record<string, string | undefined> = process.env): string[] {
  const own = env["CAIRN_INTERNET_PROBE"]?.split(",").map((s) => s.trim()).filter(Boolean);
  return own && own.length > 0 ? own : ["https://upfork.dev/"];
}

const PROBE_TIMEOUTS = { connectMs: 5_000, firstByteMs: 8_000, idleMs: 8_000, totalMs: 10_000 };

/** A GET of the provider's base address with no key: any HTTP answer means the path is open. */
export async function defaultProbe(target: ProbeTarget, signal: AbortSignal): Promise<ProbeResult> {
  try {
    const res = await send({ url: target.baseUrl, method: "GET", headers: { accept: "application/json" } }, { route: target.route, timeouts: PROBE_TIMEOUTS, signal });
    res.close();
    if (res.status === 403 || res.status === 451) return { state: "refuses", status: res.status };
    return { state: "answers", status: res.status };
  } catch (error) {
    const code = (error as { extra?: { code?: string } }).extra?.code ?? "unknown";
    return { state: "unreachable", code };
  }
}

async function defaultInternet(targets: readonly string[], route: Route, signal: AbortSignal): Promise<boolean> {
  for (const url of targets) {
    let connected = false;
    try {
      const res = await send({ url, method: "GET", headers: {} }, { route, timeouts: PROBE_TIMEOUTS, signal, onPhase: (p) => (connected ||= p === "connect" || p === "tls" || p === "http") });
      res.close();
      return true;
    } catch {
      if (connected && route.kind === "direct") return true;
    }
  }
  return false;
}
