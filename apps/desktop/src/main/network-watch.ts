/**
 * P14b: the operating system's network and power signals, passed on to the core (Ramin's decision of 2026-11-13).
 *
 * Electron 45 gives main `net.isOnline()` and powerMonitor's `suspend` and `resume`, but no event for "the network
 * changed" (checked in electron.d.ts, 45.3.1: there is none). A VPN switched on or off changes the machine's interface
 * addresses, so this compares them, and `net.isOnline()`, every few seconds: a cheap local read (no request leaves the
 * machine), timer unref'd. A change is sent to the core at once, which drops the connections in flight and wakes the
 * sessions that wait. The same signals can be raised on `app` (`cairn-network`), which is how a test simulates them.
 */
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type { NetSignalKind } from "@cairn/protocol";

export interface NetworkWatchDeps {
  isOnline(): boolean;
  /** The machine's interface addresses (default: `os.networkInterfaces()`). */
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  send(signal: NetSignalKind): void;
  log(message: string, fields?: Record<string, unknown>): void;
  everyMs?: number;
}

/** What identifies the network the machine is on: its external interfaces' addresses, sorted. */
export function networkSignature(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]>): string {
  const out: string[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list ?? []) if (!a.internal) out.push(`${name}=${a.address}`);
  }
  return out.sort().join(",");
}

export class NetworkWatch {
  readonly #d: NetworkWatchDeps;
  #timer: ReturnType<typeof setInterval> | undefined;
  #online: boolean;
  #signature: string;

  constructor(d: NetworkWatchDeps) {
    this.#d = d;
    this.#online = d.isOnline();
    this.#signature = networkSignature((d.interfaces ?? networkInterfaces)());
  }

  get online(): boolean {
    return this.#online;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.poll(), this.#d.everyMs ?? 3_000);
    this.#timer.unref?.();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** One look at the OS: online or not, and whether the interface addresses changed. */
  poll(): void {
    const online = this.#d.isOnline();
    const signature = networkSignature((this.#d.interfaces ?? networkInterfaces)());
    if (online !== this.#online) {
      this.#online = online;
      this.#signature = signature;
      this.raise(online ? "online" : "offline");
      return;
    }
    if (signature !== this.#signature) {
      this.#signature = signature;
      this.raise("changed");
    }
  }

  /** A signal, from the poll, powerMonitor, or a test. */
  raise(signal: NetSignalKind): void {
    this.#d.log("network signal", { signal });
    this.#d.send(signal);
  }
}
