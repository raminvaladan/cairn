/**
 * The core's message handler, independent of how messages arrive (Electron utility-process port or Node IPC).
 * Every message from main is parsed here, where it enters the core; an invalid one is rejected and logged.
 */
import { CoreToMain, MainToCore, PROTOCOL_VERSION, issueSummary, type CoreInfo } from "@cairn/protocol";
import type { Logger } from "@cairn/logging";
import { probeSqlite } from "./sqlite-probe.js";
import { CORE_VERSION } from "./version.js";

export interface CoreServerOptions {
  runtime: CoreInfo["runtime"];
  send: (message: CoreToMain) => void;
  log: Logger;
}

export interface CoreServer {
  readonly info: CoreInfo;
  /** Feed one raw message from main. Never throws. */
  handle(raw: unknown): Promise<void>;
  /** Sends the hello that tells main the core is listening. */
  hello(): void;
}

export function createCoreServer(opts: CoreServerOptions): CoreServer {
  const info: CoreInfo = {
    version: CORE_VERSION,
    pid: process.pid,
    runtime: opts.runtime,
    nodeVersion: process.versions.node,
  };

  function send(message: CoreToMain): void {
    // Outgoing messages are checked too: a bug here must show up in our tests, not as a coerced message in main.
    const checked = CoreToMain.safeParse(message);
    if (!checked.success) {
      opts.log.error("core produced an invalid message; not sent", { kind: message.kind, issues: issueSummary(checked.error) });
      return;
    }
    opts.send(checked.data);
  }

  async function handle(raw: unknown): Promise<void> {
    const parsed = MainToCore.safeParse(raw);
    if (!parsed.success) {
      const replyTo = readId(raw);
      opts.log.warn("rejected invalid message", {
        boundary: "main→core",
        kind: readKind(raw),
        issues: issueSummary(parsed.error),
      });
      send({
        v: PROTOCOL_VERSION,
        kind: "error",
        ...(replyTo ? { replyTo } : {}),
        code: "invalid_message",
        message: "Message rejected: it does not match the protocol.",
      });
      return;
    }
    const msg = parsed.data;
    try {
      switch (msg.kind) {
        case "ping":
          send({ v: PROTOCOL_VERSION, kind: "pong", replyTo: msg.id, sentAt: msg.sentAt, core: info });
          return;
        case "diag.sqlite": {
          const result = await probeSqlite(msg.dir);
          opts.log.info("sqlite probe", result);
          send({ v: PROTOCOL_VERSION, kind: "diag.sqlite.result", replyTo: msg.id, result });
          return;
        }
      }
    } catch (error) {
      opts.log.error("request failed", { kind: msg.kind, error });
      send({ v: PROTOCOL_VERSION, kind: "error", replyTo: msg.id, code: "internal", message: "The core could not handle the request." });
    }
  }

  return {
    info,
    handle,
    hello: () => send({ v: PROTOCOL_VERSION, kind: "hello", core: info }),
  };
}

/** The id of a rejected message, only if it is itself a valid id, so an error reply can name it. */
function readId(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const value = (raw as Record<string, unknown>)["id"];
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

/** The kind of a rejected message for the log, only if it is a short plain word (never a payload). */
function readKind(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null) return typeof raw;
  const value = (raw as Record<string, unknown>)["kind"];
  return typeof value === "string" && /^[a-z.]{1,32}$/.test(value) ? value : undefined;
}
