// P3 measurement (brief §3.6, STACK §SQLite): append throughput and read latency of the event store, under both
// durability levels, so the driver decision is backed by numbers, not words. Writes the figures to stdout; PROGRESS
// records them with the machine's state at the time.
//
// Run with:  pnpm test:perf   (builds the dist first)
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAndMigrate } from "../dist/index.js";

const EVENTS = Number(process.argv[2] ?? 10000);
const READ = Number(process.argv[3] ?? 5000);

function makeEvents(n) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = { type: "message.model.delta", payload: { text: "x".repeat(24), modelId: "m" } };
  return out;
}

function run(label, synchronous) {
  const dir = mkdtempSync(join(tmpdir(), "cairn-perf-"));
  const dbPath = join(dir, "perf.db");
  const { db, events, repos } = openAndMigrate(dbPath, { synchronous });
  const s = repos.sessions.create({ title: "perf", mode: "manual", modelId: "m" }).id;
  const batch = makeEvents(EVENTS);

  // One event per transaction (the worst case for fsync-heavy FULL).
  let t0 = performance.now();
  for (const e of batch) events.append(s, e);
  const perTxnMs = performance.now() - t0;

  // One transaction for the whole batch (how a coalesced turn is written).
  const s2 = repos.sessions.create({ title: "perf2", mode: "manual", modelId: "m" }).id;
  t0 = performance.now();
  events.appendMany(s2, batch);
  const batchedMs = performance.now() - t0;

  // Read latency of a READ-event session.
  t0 = performance.now();
  const rows = events.read(s2, { limit: READ });
  const readMs = performance.now() - t0;

  // Integrity verification cost over the whole session.
  t0 = performance.now();
  const ok = events.verifyIntegrity(s2).ok;
  const verifyMs = performance.now() - t0;

  db.close();
  rmSync(dir, { recursive: true, force: true });

  console.log(`\n[${label}] synchronous=${synchronous.toUpperCase()}`);
  console.log(`  append ${EVENTS} one-per-transaction : ${perTxnMs.toFixed(0)} ms (${Math.round(EVENTS / (perTxnMs / 1000))}/s)`);
  console.log(`  append ${EVENTS} in one transaction   : ${batchedMs.toFixed(0)} ms (${Math.round(EVENTS / (batchedMs / 1000))}/s)`);
  console.log(`  read ${rows.length} events             : ${readMs.toFixed(1)} ms`);
  console.log(`  verifyIntegrity ${EVENTS} events       : ${verifyMs.toFixed(0)} ms (ok=${ok})`);
}

run("durable", "full");
run("fast", "normal");
