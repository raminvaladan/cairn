// Child of the kill proof (packages/db/scripts/kill-proof.mjs). Opens a real Cairn database and appends events as
// fast as it can, each in its own durable (synchronous=FULL) transaction, until it is killed. It prints the session
// id on the first line so the parent knows what to verify, then writes until SIGKILL ends it mid-flight.
import { openAndMigrate } from "../dist/index.js";

const dbPath = process.argv[2];
const total = Number(process.argv[3] ?? 10000);
const synchronous = process.argv[4] === "full" ? "full" : "normal";
if (!dbPath) {
  process.stderr.write("usage: child-writer.mjs <dbPath> [total] [normal|full]\n");
  process.exit(2);
}

const { db, events, repos } = openAndMigrate(dbPath, { synchronous });
const sessionId = repos.sessions.create({ title: "kill", mode: "manual", modelId: "m" }).id;
process.stdout.write(sessionId + "\n");

for (let i = 0; i < total; i++) {
  events.append(sessionId, { type: "message.model.delta", payload: { text: "x".repeat(24), modelId: "m" } });
}

process.stdout.write("done\n");
db.close();
