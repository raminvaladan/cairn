/**
 * The core as a child process under plain Node, the way `cairn` runs it (brief §3.2): the same entry the app starts as
 * a utility process, the same messages. Every message from the core is parsed where it enters. Used by `cairn run`
 * and by the proof that ends a core process in the middle of a tool call (P5).
 */
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CoreToMain, PROTOCOL_VERSION, issueSummary, type CoreInfo, type MainToCore } from "@cairn/protocol";
import { loadOrCreateKey } from "@cairn/db";

/** A message to the core without the fields this client fills in. */
export type Outgoing = MainToCore extends infer M ? (M extends { v: unknown; id: string } ? Omit<M, "v" | "id"> : never) : never;

export class CoreChild {
  readonly child: ChildProcess;
  readonly info: CoreInfo;
  readonly #waits = new Map<string, { onMessage: (m: CoreToMain) => boolean }>();
  #exit: Promise<number | null>;
  #rejected: string[] = [];

  private constructor(child: ChildProcess, info: CoreInfo, exit: Promise<number | null>) {
    this.child = child;
    this.info = info;
    this.#exit = exit;
    child.on("message", (raw: unknown) => {
      const parsed = CoreToMain.safeParse(raw);
      if (!parsed.success) {
        this.#rejected.push(issueSummary(parsed.error).slice(0, 200));
        return;
      }
      const m = parsed.data;
      const replyTo = "replyTo" in m ? m.replyTo : undefined;
      if (replyTo === undefined) return;
      const w = this.#waits.get(replyTo);
      if (w && w.onMessage(m)) this.#waits.delete(replyTo);
    });
  }

  /** Starts the core (or, in a proof, another entry speaking the same protocol) and waits for its hello. */
  static start(opts: { logDir: string; entry?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv }): Promise<CoreChild> {
    const entry = opts.entry ?? fileURLToPath(new URL("./entry.js", import.meta.url));
    const child = fork(entry, [], {
      env: { ...(opts.env ?? process.env), CAIRN_LOG_DIR: opts.logDir },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      serialization: "json",
    });
    const exit = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`The core did not start within ${opts.timeoutMs ?? 15_000} ms.`));
      }, opts.timeoutMs ?? 15_000);
      const onMessage = (raw: unknown): void => {
        const parsed = CoreToMain.safeParse(raw);
        if (parsed.success && parsed.data.kind === "hello") {
          clearTimeout(timer);
          child.off("message", onMessage);
          resolve(new CoreChild(child, parsed.data.core, exit));
        }
      };
      child.on("message", onMessage);
      void exit.then((code) => {
        clearTimeout(timer);
        reject(new Error(`The core exited before it started (code ${code ?? "none"}).`));
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  get exited(): Promise<number | null> {
    return this.#exit;
  }

  /** Sends a request and resolves with its final reply; `onMessage` sees the stream before it (`session.event`, …). */
  request(message: Outgoing, onMessage?: (m: CoreToMain) => void): Promise<CoreToMain> {
    const id = randomUUID().replace(/-/g, "");
    return new Promise((resolve, reject) => {
      const streaming = new Set(["session.accepted", "session.event"]);
      this.#waits.set(id, {
        onMessage: (m) => {
          if (streaming.has(m.kind)) {
            onMessage?.(m);
            return false;
          }
          resolve(m);
          return true;
        },
      });
      void this.#exit.then((code) => {
        if (this.#waits.delete(id)) reject(new CoreExitedError(code));
      });
      this.child.send({ v: PROTOCOL_VERSION, id, ...message });
    });
  }

  /** Ends the core: politely by closing the channel, or `hard` (a crash, as the resume proof needs). */
  async stop(hard = false): Promise<void> {
    if (this.child.exitCode !== null) return;
    if (hard) this.child.kill("SIGKILL");
    else if (this.child.connected) this.child.disconnect();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 5_000);
    await this.#exit;
    clearTimeout(timer);
  }
}

export class CoreExitedError extends Error {
  constructor(readonly code: number | null) {
    super(`The core stopped unexpectedly (exit code ${code ?? "none"}).`);
    this.name = "CoreExitedError";
  }
}

/**
 * The master key of the CLI's secure storage: a key file in its data directory (D-P3-11), made on first use. The
 * desktop app's key is protected by Electron's `safeStorage`, which plain Node cannot reach (D-P5-10).
 */
export function cliMasterKeyHex(dataDir: string): string {
  return loadOrCreateKey(join(dataDir, "secure", "cli-master.key")).toString("hex");
}
