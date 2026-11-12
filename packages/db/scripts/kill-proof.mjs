// P3 proof (brief §3.4, §7.5): a kill at a random point during 10,000 event writes, repeated, never leaves a corrupt
// database or a torn event. Two phases:
//
//   A. Single appends, the kill spread across the whole run. Each cycle targets a bucket — early, middle, late, and
//      the last hundred events — kills the writer when it reaches that point, reopens, and checks PRAGMA
//      integrity_check is "ok" and the log is gap-free with every checksum valid up to the last committed event.
//      Buckets prove the guarantee holds wherever the process dies, not only at the start.
//
//   B. appendMany batches. A 10,000-event batch is one transaction; the writer is killed mid-batch, and the reopened
//      database must hold either all 10,000 or none — never a partial batch.
//
// 6 cycles per bucket (24) in phase A, 8 in phase B: enough to land a kill in every stage several times. A single
// failure exits non-zero. Run with: pnpm test:kill   (builds the dist first).
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { openAndMigrate } from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const CHILD = join(here, "child-writer.mjs");
const TOTAL = Number(process.argv[2] ?? 10000);
const SYNC = process.argv[3] === "full" ? "full" : "normal";
const PER_BUCKET = 6;
const BATCH_CYCLES = 8;

// Each bucket is a [min, max] target event count; the kill is sent when the writer first passes a random point in it.
const BUCKETS = {
  early: [50, 1000],
  middle: [4000, 6000],
  late: [8000, 9500],
  "last-100": [9900, 9990],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exited = (child) => new Promise((r) => child.once("exit", () => r()));
const randIn = ([lo, hi]) => lo + Math.floor(Math.random() * (hi - lo + 1));

function spawnChild(dbPath, mode) {
  return spawn(process.execPath, ["--disable-warning=ExperimentalWarning", CHILD, dbPath, String(TOTAL), SYNC, mode], {
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/** Verify a reopened database: integrity_check ok, and the session's log gap-free with valid checksums. */
function verify(dbPath, sessionId) {
  const { db, events } = openAndMigrate(dbPath);
  const integrity = db.integrityCheck();
  const report = events.verifyIntegrity(sessionId);
  const count = events.count(sessionId);
  db.close();
  return { integrity, ok: report.ok, reason: report.reason, count };
}

function fail(msg, detail) {
  console.error(`FAIL ${msg}:`, detail);
  process.exit(1);
}

// ── Phase A: single appends, kill spread across buckets ──────────────────────────────────────────────────────────
console.log(`Phase A — single appends, synchronous=${SYNC.toUpperCase()}, kill spread across the run:`);
for (const [bucket, range] of Object.entries(BUCKETS)) {
  const counts = [];
  let killedWhileRunning = 0;
  for (let i = 0; i < PER_BUCKET; i++) {
    const dir = mkdtempSync(join(tmpdir(), "cairn-killA-"));
    const dbPath = join(dir, "session.db");
    try {
      const child = spawnChild(dbPath, "single");
      const target = randIn(range);
      const sessionId = await new Promise((resolve, reject) => {
        const rl = createInterface({ input: child.stdout });
        let sid;
        rl.on("line", (line) => {
          if (line.startsWith("session ")) sid = line.slice("session ".length).trim();
          else if (line.startsWith("progress ")) {
            if (Number(line.slice("progress ".length)) >= target && child.exitCode === null) {
              if (child.exitCode === null) killedWhileRunning++;
              child.kill("SIGKILL");
              rl.close();
              resolve(sid);
            }
          } else if (line === "done") {
            rl.close();
            resolve(sid); // finished before the kill landed (possible for last-100); still valid
          }
        });
        child.once("exit", () => (sid ? resolve(sid) : reject(new Error("child exited with no session id"))));
      });
      await exited(child);
      const v = verify(dbPath, sessionId);
      counts.push(v.count);
      if (v.integrity !== "ok" || !v.ok) fail(`bucket ${bucket} cycle ${i}`, v);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log(
    `  ${bucket.padEnd(9)} killed-while-running ${killedWhileRunning}/${PER_BUCKET}; committed events ${Math.min(...counts)}–${Math.max(...counts)}; all gap-free, checksums valid, integrity ok`,
  );
}

// ── Phase B: appendMany batch atomicity ──────────────────────────────────────────────────────────────────────────
console.log(`\nPhase B — appendMany of ${TOTAL} in one transaction, killed mid-batch (all or nothing):`);
let whole = 0;
let none = 0;
for (let i = 0; i < BATCH_CYCLES; i++) {
  const dir = mkdtempSync(join(tmpdir(), "cairn-killB-"));
  const dbPath = join(dir, "session.db");
  try {
    const child = spawnChild(dbPath, "batch");
    const sessionId = await new Promise((resolve, reject) => {
      const rl = createInterface({ input: child.stdout });
      let sid;
      rl.on("line", (line) => {
        if (line.startsWith("session ")) sid = line.slice("session ".length).trim();
        else if (line === "batch-start") {
          rl.close();
          resolve(sid);
        } else if (line === "done") {
          rl.close();
          resolve(sid);
        }
      });
      child.once("exit", () => (sid ? resolve(sid) : reject(new Error("child exited with no session id"))));
    });
    await sleep(1 + Math.floor(Math.random() * 60)); // land somewhere inside the batch transaction
    child.kill("SIGKILL");
    await exited(child);
    const v = verify(dbPath, sessionId);
    if (v.integrity !== "ok" || !v.ok) fail(`batch cycle ${i}`, v);
    if (v.count === TOTAL) whole++;
    else if (v.count === 0) none++;
    else fail(`batch cycle ${i}: partial batch`, v); // a torn batch would be the bug
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log(`  ${BATCH_CYCLES} cycles: ${whole} committed the whole batch, ${none} committed none — never a partial batch`);

console.log(`\nPASS (synchronous=${SYNC.toUpperCase()}): kills across the whole run and mid-batch — no corruption, no torn event, no partial batch.`);
