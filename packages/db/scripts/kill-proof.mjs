// P3 proof (brief §3.4, §7.5): a kill at a random point during 10,000 event writes, repeated, never leaves a corrupt
// database or a torn event. Each iteration spawns child-writer.mjs, lets it write for a random moment, SIGKILLs it
// mid-write, then reopens the database and checks: PRAGMA integrity_check is "ok", and the event log is gap-free with
// every checksum valid up to the last event that committed. A single failure exits non-zero.
//
// Run with:  pnpm test:kill   (builds the dist first)
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openAndMigrate } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const CHILD = join(here, "child-writer.mjs");
const ITERATIONS = Number(process.argv[2] ?? 20);
const TOTAL = Number(process.argv[3] ?? 10000);
const SYNC = process.argv[4] === "full" ? "full" : "normal";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Spawn the writer; resolve with { child, sessionId } once it has printed its session id. */
function start(dbPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", CHILD, dbPath, String(TOTAL), SYNC], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let buffer = "";
    let got = false;
    child.stdout.on("data", (chunk) => {
      if (got) return;
      buffer += chunk.toString();
      const nl = buffer.indexOf("\n");
      if (nl >= 0) {
        got = true;
        resolve({ child, sessionId: buffer.slice(0, nl).trim() });
      }
    });
    child.once("error", reject);
    child.once("exit", () => {
      if (!got) reject(new Error("child exited before printing a session id"));
    });
  });
}

const exited = (child) => new Promise((r) => child.once("exit", (code, signal) => r({ code, signal })));

let minCount = Infinity;
let maxCount = 0;
let finishedEarly = 0;

for (let i = 0; i < ITERATIONS; i++) {
  const dir = mkdtempSync(join(tmpdir(), "cairn-kill-"));
  const dbPath = join(dir, "session.db");
  try {
    const { child, sessionId } = await start(dbPath);
    await sleep(20 + Math.floor(Math.random() * 400));
    const killedWhileRunning = child.exitCode === null;
    child.kill("SIGKILL");
    await exited(child);
    if (!killedWhileRunning) finishedEarly++;

    const { db, events } = openAndMigrate(dbPath);
    const integrity = db.integrityCheck();
    const report = events.verifyIntegrity(sessionId);
    const count = events.count(sessionId);
    db.close();

    minCount = Math.min(minCount, count);
    maxCount = Math.max(maxCount, count);

    if (integrity !== "ok" || !report.ok) {
      console.error(
        `FAIL iteration ${i}: integrity=${integrity} verify=${report.ok} reason=${report.reason ?? "-"} count=${count}`,
      );
      process.exit(1);
    }
    console.log(`iteration ${i}: killed, reopened — integrity ok, ${count} events, gap-free, checksums valid`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(
  `\nPASS (synchronous=${SYNC.toUpperCase()}): ${ITERATIONS} kill/reopen cycles, ${TOTAL} writes each. ` +
    `events committed before the kill ranged ${minCount}–${maxCount}; ` +
    `${finishedEarly} run(s) finished before the kill landed. No corruption, no torn event.`,
);
