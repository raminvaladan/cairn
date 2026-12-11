import { execFile } from "node:child_process";
import { join } from "node:path";
import { z } from "zod";
import { defineTool } from "@cairn/tools";

export const DESKTOP_SHUTDOWN = "desktop_shutdown";
/**
 * Ramin, 2026-12-08: three minutes, not fifteen seconds. When shutdown is asked for at the end of a task, the model must
 * still have time to send its whole final message — the app and the person's screen survive the request otherwise cut
 * off mid-reply. The person can cancel the whole countdown from the banner at any point of it.
 */
const NOTICE_MS = 180_000;

export type PowerUpdate = {
  state: "waiting" | "countdown" | "cancelled" | "requested" | "failed";
  at?: number;
};

/** Plans live in this app process. A crash or restart cannot silently replay a shutdown. */
export class DesktopPower {
  #pending: { sessionId: string; publish: (update: PowerUpdate) => void; timer?: ReturnType<typeof setTimeout> } | undefined;
  #dispatchingSession: string | undefined;
  constructor(private readonly requestShutdown: () => Promise<void> = requestWindowsShutdown, private readonly flush: () => void = () => {}) {}

  active(sessionId: string): boolean {
    return this.#pending?.sessionId === sessionId || this.#dispatchingSession === sessionId;
  }

  schedule(sessionId: string, when: "now" | "after_success", publish: (update: PowerUpdate) => void): string | undefined {
    if (this.#pending || this.#dispatchingSession) return "Cairn already has a pending shutdown.";
    this.#pending = { sessionId, publish };
    if (when === "now") this.complete(sessionId);
    else publish({ state: "waiting" });
    return undefined;
  }

  complete(sessionId: string): void {
    const pending = this.#pending;
    if (pending?.sessionId !== sessionId || pending.timer) return;
    pending.publish({ state: "countdown", at: Date.now() + NOTICE_MS });
    pending.timer = setTimeout(() => {
      this.#pending = undefined;
      this.#dispatchingSession = sessionId;
      void Promise.resolve().then(() => { this.flush(); return this.requestShutdown(); }).then(
        () => pending.publish({ state: "requested" }),
        () => pending.publish({ state: "failed" }),
      ).finally(() => { this.#dispatchingSession = undefined; }).catch(() => {
        // The app can exit while Windows processes the request, closing the session database.
      });
    }, NOTICE_MS);
  }

  cancel(sessionId?: string): boolean {
    const pending = this.#pending;
    if (!pending || (sessionId !== undefined && sessionId !== pending.sessionId)) return false;
    this.#pending = undefined;
    clearTimeout(pending.timer);
    pending.publish({ state: "cancelled" });
    return true;
  }
}

function requestWindowsShutdown(): Promise<void> {
  const executable = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "shutdown.exe");
  return new Promise<void>((resolve, reject) => {
    execFile(executable, ["/s", "/t", "0"], { windowsHide: true, timeout: 5_000 }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

export function desktopShutdownTool(schedule: (sessionId: string, when: "now" | "after_success") => string | undefined) {
  return defineTool({
    name: DESKTOP_SHUTDOWN,
    description: "Use only if the user requests shutting down this Windows computer. Choose after_success for requests to shut down when the task finishes. Cairn asks the person and manages a cancellable countdown itself. This tool is independent of the learning recap.",
    input: z.strictObject({ when: z.enum(["now", "after_success"]) }),
    kind: "command",
    origin: "app",
    async run({ when }, ctx) {
      const error = schedule(ctx.sessionId, when);
      return {
        kind: "result",
        ok: !error,
        output: error ?? (when === "now" ? "Shutdown requested. The user has three minutes it can be cancelled in, so send your whole final message now." : "Cairn will start a cancellable three-minute shutdown countdown after the task succeeds. Continue the requested work."),
      };
    },
  });
}
