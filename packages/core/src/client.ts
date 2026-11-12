/**
 * Starts the core under plain Node as a child process and talks to it over Node IPC, the way `apps/cli` does.
 * Messages from the core are parsed where they enter, like main does for the utility process.
 */
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { CoreToMain, PROTOCOL_VERSION, issueSummary, type CoreInfo } from "@cairn/protocol";
import { createLogger } from "@cairn/logging";

export type { CoreInfo };

/** Starts the core under this Node, sends one ping, resolves with its pong. */
export async function pingCore(logDir: string, timeoutMs = 15_000): Promise<{ core: CoreInfo; roundTripMs: number }> {
  const log = createLogger({ dir: logDir, name: "cli", src: "cli" });
  const entry = fileURLToPath(new URL("./entry.js", import.meta.url));
  const child = fork(entry, [], {
    env: { ...process.env, CAIRN_LOG_DIR: logDir },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    serialization: "json",
  });
  const id = randomUUID().replace(/-/g, "");
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The core did not answer within ${timeoutMs} ms.`)), timeoutMs);
      let sentAt = 0;
      child.on("message", (raw: unknown) => {
        // Messages from the core are parsed where they enter the CLI, like main does.
        const parsed = CoreToMain.safeParse(raw);
        if (!parsed.success) {
          log.warn("rejected invalid message", { boundary: "core→cli", issues: issueSummary(parsed.error) });
          return;
        }
        const msg = parsed.data;
        if (msg.kind === "hello") {
          sentAt = performance.now();
          child.send({ v: PROTOCOL_VERSION, kind: "ping", id, sentAt: Date.now() });
        } else if (msg.kind === "pong" && msg.replyTo === id) {
          clearTimeout(timer);
          resolve({ core: msg.core, roundTripMs: performance.now() - sentAt });
        } else if (msg.kind === "error") {
          clearTimeout(timer);
          reject(new Error(msg.message));
        }
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`The core exited before answering (code ${code ?? "none"}).`));
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  } finally {
    if (child.connected) child.disconnect();
    child.kill();
  }
}

