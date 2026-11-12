// Child of the kill proof (packages/db/scripts/kill-proof.mjs). Opens a real Cairn database and writes events until
// it is killed. It prints the session id first so the parent knows what to verify.
//   mode "single" (default): one event per transaction, printing `progress <n>` every 25 events so the parent can
//     kill at a chosen point anywhere in the run.
//   mode "batch": the whole run as one appendMany transaction, printing `batch-start` just before it, so the parent
//     can kill mid-batch and check the batch landed wholly or not at all.
import { openAndMigrate } from "../dist/index.js";

const dbPath = process.argv[2];
const total = Number(process.argv[3] ?? 10000);
const synchronous = process.argv[4] === "full" ? "full" : "normal";
const mode = process.argv[5] === "batch" ? "batch" : "single";
if (!dbPath) {
  process.stderr.write("usage: child-writer.mjs <dbPath> [total] [normal|full] [single|batch]\n");
  process.exit(2);
}

const { db, events, repos } = openAndMigrate(dbPath, { synchronous });
const sessionId = repos.sessions.create({ title: "kill", mode: "manual", modelId: "m" }).id;
process.stdout.write("session " + sessionId + "\n");

const make = () => ({ type: "message.model.delta", payload: { text: "x".repeat(24), modelId: "m" } });

if (mode === "batch") {
  const batch = Array.from({ length: total }, make);
  process.stdout.write("batch-start\n");
  events.appendMany(sessionId, batch);
  process.stdout.write("done\n");
} else {
  for (let i = 0; i < total; i++) {
    events.append(sessionId, make());
    if ((i + 1) % 25 === 0) process.stdout.write(`progress ${i + 1}\n`);
  }
  process.stdout.write("done\n");
}

db.close();
