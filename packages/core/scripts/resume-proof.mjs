// P5 proof: a session whose core process is ended abruptly resumes correctly (brief §12, P5).
//
// For each point of a turn, REPEATS times: start a real core process (proof-host.mjs, the built core server), run a
// scripted session against the fake provider, end the process with SIGKILL (TerminateProcess on Windows) the moment
// the log reaches that point, start a new process on the same data directory, resume, and check from the log:
//   - the database is whole (integrity check of every event);
//   - every tool call requested has exactly one result (nothing lost silently);
//   - no call ran twice (the `mark` tool's side effects are counted in a file);
//   - a call cut while running is recorded `interrupted`, a model message cut mid-stream `abandoned (crash)`;
//   - the session then finishes its turn.
// Run with `pnpm test:resume` (builds first). Ports: the fake provider on 7313.
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openAndMigrate } from "@cairn/db";
import { FakeProvider, testPassport } from "@cairn/providers/fake";
import { CoreChild, cliMasterKeyHex } from "../dist/index.js";

const HOST = fileURLToPath(new URL("./proof-host.mjs", import.meta.url));
// P14b: the core's internet check goes to a local port where nothing listens (never a real address).
process.env.CAIRN_INTERNET_PROBE = "http://127.0.0.1:7312/";
const REPEATS = Number(process.env.RESUME_REPEATS ?? 5);
const KEY = "PLACEHOLDER.p5.resume.key.not.real";

const fake = new FakeProvider({ script: {} });
await fake.start(7313);

const call = (name, args, id) => ({ reply: { kind: "tool_calls", calls: [{ name, arguments: JSON.stringify(args), id }] } });
const say = (text, delivery) => ({ reply: { kind: "text", text }, ...(delivery ? { delivery } : {}) });

/** The points of a turn where the process is ended: when the log reaches `at`, wait `delayMs`, then kill. */
const POINTS = [
  { name: "waiting for the model", at: "message.user", delayMs: 150, turns: () => [say("never seen", { headersDelayMs: 4_000 }), say("Answered after the restart.")] },
  { name: "mid-stream", at: "message.model.delta", delayMs: 0, turns: () => [{ ...say("A long answer streaming in small pieces so the process can be ended in the middle of it."), chunkChars: 3, delivery: { eventDelayMs: 40 } }, say("Answered again after the restart.")] },
  { name: "tool call requested", at: "tool.call.requested", delayMs: 0, turns: (f) => [call("mark", { file: f, tag: "A", ms: 3_000 }, "c1"), say("Done after the restart.")] },
  { name: "inside the tool", at: "tool.started", delayMs: 300, turns: (f) => [call("mark", { file: f, tag: "A", ms: 3_000 }, "c1"), say("Done after the restart.")] },
  { name: "after the result, next model call in flight", at: "tool.result", delayMs: 150, turns: (f) => [call("mark", { file: f, tag: "A", ms: 0 }, "c1"), say("never seen", { headersDelayMs: 4_000 }), say("Done after the restart.")] },
  { name: "waiting for the person", at: "question.asked", delayMs: 100, turns: () => [call("ask_user", { title: "Go ahead", questions: [{ question: "Go ahead?", options: [{ label: "Yes", consequence: "The work goes on." }, { label: "No", consequence: "The work stops here." }], recommended: "Yes", reason: "Nothing is lost either way.", reversible: false }] }, "q1"), say("Went ahead.")] },
  // P14b: the path to the model is closed (the fake stops listening) and the session waits; the core is killed then.
  // After the restart the session waits again, and goes on by itself when the path opens.
  { name: "waiting for the connection", at: "connection.waiting", delayMs: 300, cut: true, turns: () => [say("never seen", { headersDelayMs: 4_000 }), say("Answered after the cut and the restart.")] },
];

async function startCore(dir) {
  const core = await CoreChild.start({ logDir: join(dir, "logs"), entry: HOST });
  const r = await core.request({ kind: "secure.unlock", keyHex: cliMasterKeyHex(dir) });
  if (r.kind !== "ok") throw new Error("unlock failed");
  return core;
}

async function trial(point, n) {
  const dir = mkdtempSync(join(tmpdir(), "cairn-resume-"));
  const marks = join(dir, "marks.txt");
  try {
    fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: [] });
    let core = await startCore(dir);
    const added = await core.request({ kind: "providers.add", dir, input: { provider: "custom", format: "openai", label: "Fake", baseUrl: fake.baseUrl, apiKey: KEY } });
    if (added.kind !== "providers.add.result" || !added.outcome.ok) throw new Error("account not added");
    const accountId = added.outcome.account.id;
    await core.request({ kind: "providers.models.set", dir, accountId, modelKeys: ["fake-model"] });
    // The passport of a tool-capable test model, set straight in the database (no message for it before P7).
    const db = openAndMigrate(join(dir, "cairn.db"));
    db.repos.providers.updatePassport(accountId, "fake-model", testPassport("openai", { modelKey: "fake-model", tier: "strong", contextWindow: 200_000, maxOutputTokens: 4_096 }));
    await core.request({ kind: "settings.network.set", dir, settings: { proxy: { mode: "none" }, timeouts: { connectMs: 2_000, firstByteMs: 10_000, idleMs: 5_000, totalMs: 30_000 }, maxAttempts: 2 } });
    fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: point.turns(marks) });

    // Run until the point, then end the process abruptly.
    let sessionId = "";
    let killedAt = "";
    const run = core
      .request({ kind: "session.run", dir, onQuestion: "wait", run: { action: "start", title: "resume", model: { accountId, modelKey: "fake-model" }, folders: [], mode: "manual", text: "Do the thing" } }, (m) => {
        if (m.kind === "session.accepted") sessionId = m.sessionId;
        if (point.cut && m.kind === "session.event" && m.event.type === "message.user") setTimeout(() => void fake.cut(), 200);
        if (m.kind === "session.event" && m.event.type === point.at && !killedAt) {
          killedAt = m.event.type;
          setTimeout(() => void core.stop(true), point.delayMs);
        }
      })
      .catch((e) => e);
    const ended = await run;
    if (!killedAt) throw new Error(`the run ended before reaching ${point.at}: ${JSON.stringify(ended)}`);
    await core.exited;
    const before = db.events.read(sessionId);
    const lastBefore = before.at(-1)?.type;
    const state = describe(before);

    // A new process on the same data directory resumes the session.
    core = await startCore(dir);
    let waitedAgain = false;
    let outcome = await core.request({ kind: "session.run", dir, onQuestion: "stop", run: { action: "resume", sessionId } }, (m) => {
      // P14b: still cut after the restart, the session waits again; then the path opens.
      if (point.cut && m.kind === "session.event" && m.event.type === "connection.waiting" && !waitedAgain) {
        waitedAgain = true;
        setTimeout(() => void fake.restore(), 1_000);
      }
    });
    if (outcome.kind === "session.outcome" && outcome.outcome.status === "needs_user") {
      outcome = await core.request({ kind: "session.run", dir, onQuestion: "stop", run: { action: "answer", sessionId, text: "yes" } });
    }
    await core.stop();
    const after = db.events.read(sessionId);
    const integrity = db.events.verifyIntegrity(sessionId);
    db.db.close();

    const requested = after.filter((e) => e.type === "tool.call.requested").map((e) => e.payload.callId);
    const results = after.filter((e) => e.type === "tool.result").map((e) => e.payload.callId);
    const lost = requested.filter((id) => results.filter((r) => r === id).length !== 1);
    const starts = existsSync(marks) ? readFileSync(marks, "utf8").split("\n").filter((l) => l.startsWith("start")).length : 0;
    const interrupted = after.filter((e) => e.type === "tool.result" && e.payload.code === "interrupted").length;
    const abandoned = after.filter((e) => e.type === "message.model.abandoned" && e.payload.reason === "crash").length;
    const resumed = after.find((e) => e.type === "session.resumed")?.payload;
    const waits = after.filter((e) => e.type === "connection.waiting").length;
    const ok =
      (!point.cut || (waits === 2 && waitedAgain && after.some((e) => e.type === "connection.resumed" && e.payload.how === "path_open"))) &&
      integrity.ok &&
      lost.length === 0 &&
      starts <= 1 &&
      outcome.kind === "session.outcome" &&
      outcome.outcome.status === "done" &&
      (state.running ? interrupted === 1 : interrupted === 0) &&
      (state.partial ? abandoned === 1 : abandoned === 0);
    return { point: point.name, n, ok, ...(point.cut ? { waits } : {}), lastBefore, state: state.words, resumed: resumed?.reason, did: whatResumeDid(after, before.length), toolRuns: starts, interrupted, abandoned, lost: lost.length, integrity: integrity.ok, events: `${before.length}→${after.length}` };
  } finally {
    await fake.restore();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What the log said at the moment the process was ended. */
function describe(events) {
  const started = new Set(events.filter((e) => e.type === "tool.started").map((e) => e.payload.callId));
  const done = new Set(events.filter((e) => e.type === "tool.result").map((e) => e.payload.callId));
  const asking = new Set(events.filter((e) => e.type === "question.asked").map((e) => e.payload.callId));
  const running = [...started].some((id) => !done.has(id) && !asking.has(id));
  const lastDelta = events.findLastIndex((e) => e.type === "message.model.delta");
  const lastEnd = events.findLastIndex((e) => e.type === "message.model.completed" || e.type === "message.model.abandoned");
  const partial = lastDelta > lastEnd;
  const asked = events.some((e) => e.type === "question.asked") && !events.some((e) => e.type === "question.answered");
  const waiting = events.findLastIndex((e) => e.type === "connection.waiting") > events.findLastIndex((e) => e.type === "connection.resumed");
  const words = running ? "a call running (started, no result)" : partial ? "a model message half streamed" : asked ? "a question waiting" : waiting ? "waiting for the connection" : "between steps";
  return { running, partial, asked, words };
}

/** The first events the resumed process wrote, in short. */
function whatResumeDid(after, from) {
  return after
    .slice(from)
    .filter((e) => !["usage.recorded", "message.model.delta"].includes(e.type))
    .slice(0, 4)
    .map((e) => (e.type === "tool.result" ? `tool.result(${e.payload.code ?? "ok"})` : e.type === "message.model.abandoned" ? `abandoned(${e.payload.reason})` : e.type))
    .join(", ");
}

const rows = [];
for (const point of POINTS) for (let n = 1; n <= REPEATS; n++) rows.push(await trial(point, n));
await fake.stop();

for (const r of rows) console.log(JSON.stringify(r));
const failed = rows.filter((r) => !r.ok);
console.log(`\n[P5] resume proof: ${rows.length} abrupt ends (${POINTS.length} points × ${REPEATS}), ${rows.length - failed.length} resumed correctly, ${failed.length} failed`);
for (const p of POINTS) {
  const mine = rows.filter((r) => r.point === p.name);
  const states = [...new Set(mine.map((r) => r.state))].join(" / ");
  console.log(`[P5]   ${p.name}: ${mine.filter((r) => r.ok).length}/${mine.length}; log at the end: ${states}; resume did: ${[...new Set(mine.map((r) => r.did))].join(" | ")}; tool runs ${[...new Set(mine.map((r) => r.toolRuns))].join("/")}`);
}
process.exit(failed.length === 0 ? 0 : 1);
