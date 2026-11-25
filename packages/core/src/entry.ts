/**
 * The one core entry (brief §3.2). The same file runs:
 *  - as an Electron utility process started by main (`process.parentPort` exists), and
 *  - under plain Node, forked by `apps/cli` with an IPC channel (`process.send` exists).
 * It imports no Electron: the utility-process port is reached through `process`, typed locally below.
 */
import { createLogger } from "@cairn/logging";
import type { CoreToMain } from "@cairn/protocol";
import { createCoreServer } from "./server.js";

interface ParentPort {
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;
const runtime = parentPort ? "electron" : "node";
const logDir = process.env["CAIRN_LOG_DIR"];

const log = createLogger({
  ...(logDir ? { dir: logDir } : {}),
  name: "core",
  src: "core",
  ...(logDir ? {} : { echo: (line: string) => process.stderr.write(line) }),
});

let send: (message: CoreToMain) => void;
if (parentPort) {
  send = (m) => parentPort.postMessage(m);
} else if (process.send) {
  const toParent = process.send.bind(process);
  send = (m) => {
    toParent(m);
  };
  // The CLI went away: nothing is listening, so stop.
  process.on("disconnect", () => process.exit(0));
} else {
  process.stderr.write("cairn core: no parent channel. Start it from the app or from `cairn`, not directly.\n");
  process.exit(2);
}

const server = createCoreServer({ runtime, send, log, ...(parentPort && process.env["CAIRN_APP_VERSION"] ? { appVersion: process.env["CAIRN_APP_VERSION"] } : {}) });

if (parentPort) parentPort.on("message", (event) => void server.handle(event.data));
else process.on("message", (message) => void server.handle(message));

process.on("uncaughtException", (error) => {
  log.error("uncaught exception; exiting so the supervisor restarts the core", { error });
  process.exit(1);
});
process.on("unhandledRejection", (reason) => {
  log.error("unhandled rejection; exiting so the supervisor restarts the core", { reason });
  process.exit(1);
});

log.info("core started", { ...server.info });
server.hello();
