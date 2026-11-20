/**
 * `cairn run` from the built CLI (P5): one session with no window, against the scripted fake provider on 7313, with
 * each documented exit code, the machine-readable form, answering a question and continuing after a failure in later
 * runs, and the session written to the database the CLI's core opened.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { openAndMigrate } from "@cairn/db";
import { ROOT } from "./paths.js";

const CLI = join(ROOT, "apps/cli/dist/main.js");
const KEY = "PLACEHOLDER.p5.cli.key.not.real";
const fake = new FakeProvider({ script: {} });
let dataDir = "";

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  await fake.start(7313);
  dataDir = mkdtempSync(join(tmpdir(), "cairn-cli-run-"));
});
test.afterAll(async () => {
  await fake.stop();
  rmSync(dataDir, { recursive: true, force: true });
});

function env(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, CAIRN_API_KEY: KEY };
  for (const k of Object.keys(e)) if (["NODE_OPTIONS", "NODE_PATH"].includes(k.toUpperCase())) delete e[k];
  return e;
}

/** Runs the CLI without blocking this process (the fake provider answers from it). */
function cairn(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, "run", ...args, "--data-dir", dataDir, "--log-dir", join(dataDir, "logs")], { env: env(), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`cairn run did not finish in 60 s\n${stderr}`));
    }, 60_000);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const provider = () => ["--base-url", fake.baseUrl, "--format", "openai", "--model", "fake-model"];
const load = (turns: unknown[]) => fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: turns as never });
const call = (name: string, args: unknown, id: string) => ({ reply: { kind: "tool_calls", calls: [{ name, arguments: JSON.stringify(args), id }] } });
const say = (text: string) => ({ reply: { kind: "text", text } });

test("done (0): --json prints every event and the outcome, one JSON object per line", async () => {
  load([call("task_list", { items: [{ text: "Say hello", state: "in_progress" }] }, "c1"), say("Hello from the fake.")]);
  const r = await cairn(["Say hello", ...provider(), "--json"]);
  expect(r.code, r.stderr).toBe(0);
  const lines = r.stdout.trim().split("\n").map((l) => JSON.parse(l) as { type: string; event?: { type: string; sessionId: string }; outcome?: { status: string }; exitCode?: number; sessionId?: string });
  expect(lines[0]?.type).toBe("accepted");
  expect(lines.at(-1)).toMatchObject({ type: "outcome", outcome: { status: "done", lastText: "Hello from the fake." }, exitCode: 0 });
  const events = lines.filter((l) => l.type === "event").map((l) => l.event?.type);
  expect(events).toEqual(expect.arrayContaining(["session.created", "message.user", "tool.call.requested", "tasklist.changed", "message.model.completed", "turn.ended"]));
  // The same log the core wrote: every event printed is in the CLI's database, whole.
  const db = openAndMigrate(join(dataDir, "cairn.db"));
  try {
    const sessionId = lines[0]?.sessionId ?? "";
    expect(db.events.count(sessionId)).toBe(events.length);
    expect(db.events.verifyIntegrity(sessionId).ok).toBe(true);
  } finally {
    db.db.close();
  }
});

test("needs the user (4), then --answer finishes it (0); the answer is printed for a person", async () => {
  // Q1: ask_user takes the card shape the app enforces (one sentence, options with consequences, a recommendation).
  const card = { title: "The fix", questions: [{ question: "Use the short way?", options: [{ label: "yes", consequence: "A two-line fix." }, { label: "no", consequence: "The longer, safer fix." }], recommended: "yes", reason: "It is enough here.", reversible: false }] };
  load([call("ask_user", card, "q1"), say("Used the short way.")]);
  const first = await cairn(["Fix it", ...provider()]);
  expect(first.code, first.stderr).toBe(4);
  expect(first.stderr).toContain("The question: Use the short way?");
  const id = /cairn run --session ([0-9A-Z]{26}) --answer/.exec(first.stderr)?.[1] ?? "";
  expect(id).toHaveLength(26);
  const second = await cairn(["--session", id, "--answer", "yes"]);
  expect(second.code, second.stderr).toBe(0);
  expect(second.stdout).toContain("Used the short way.");
  expect(second.stderr).toMatch(/cairn: done after \d+ model steps?\./);
});

test("failed (1) keeps the turn: --continue goes on (0)", async () => {
  load([{ reply: { kind: "error", error: "quota" } }]);
  const first = await cairn(["Try", ...provider()]);
  expect(first.code).toBe(1);
  expect(first.stderr).toMatch(/cairn: failed after \d+ model steps?\.\nThe model call failed: .*the work so far is kept/);
  const id = /--session ([0-9A-Z]{26}) --continue/.exec(first.stderr)?.[1] ?? "";
  load([say("Carried on.")]);
  const second = await cairn(["--session", id, "--continue"]);
  expect(second.code, second.stderr).toBe(0);
  expect(second.stdout).toContain("Carried on.");
});

test("stopped by a limit (3): a model going in circles, with the plain explanation", async () => {
  fake.load({ acceptKeys: [KEY], models: [{ id: "fake-model" }], turns: [call("read_output", { callId: "nothing" }, "r1")] as never, whenExhausted: "repeat_last" });
  const r = await cairn(["Loop", ...provider()]);
  expect(r.code).toBe(3);
  expect(r.stderr).toContain("cairn: stopped by a limit after 3 model steps.");
  expect(r.stderr).toContain("Stopped: the model called read_output with the same input 3 times and got the same result each time, so it was going in circles.");
});

test("usage (2): a wrong command line", async () => {
  const r = await cairn(["--continue"]);
  expect(r.code).toBe(2);
  expect(r.stderr).toContain("--continue, --resume, --answer and --switch-model need --session <id>");
});
