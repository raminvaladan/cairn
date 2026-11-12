/**
 * The P5 proofs that run in one process (brief §12): scripted sessions replay identically; a long session stays inside
 * a small budget with its pinned items kept; the token estimator's error against the fake's reported usage; the
 * loop's own overhead per step and the cost of resuming a 5,000-event session. Numbers are printed (`[P5]` lines) and
 * copied into docs/PROGRESS.md. The crash proof needs a real process to end, so it is a script: `pnpm test:resume`.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { FakeProvider } from "@cairn/providers/fake";
import type { StoredEvent } from "@cairn/protocol";
import { SessionView } from "./view.js";
import { bodies, calls, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";

const fake = new FakeProvider({ script: {} });
beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
const kits: Kit[] = [];
afterEach(() => {
  for (const k of kits.splice(0)) k.close();
  resetCallIds();
});
const report = (line: string): void => {
  process.stdout.write(`[P5] ${line}\n`);
};

const ULID = /[0-9A-HJKMNP-TV-Z]{26}/g;
/**
 * An event for comparison. Excluded: `ts` (the wall clock), `checksum` (a hash over the envelope, so over `id` and
 * `ts`), and every `durationMs` (how long a tool took). Ids are not dropped but compared up to a consistent renaming:
 * every ULID (event, session, turn, step, message, environment and model ids, and those inside item ids such as
 * `u:<id>`) becomes `<id N>` by order of first appearance, so the same structure of references must hold in both.
 */
function normalise(events: readonly StoredEvent[]): unknown[] {
  const names = new Map<string, string>();
  const rename = (u: string): string => {
    if (!names.has(u)) names.set(u, `<id ${names.size}>`);
    return names.get(u) as string;
  };
  return events.map((e) => {
    const { ts: _ts, checksum: _c, ...rest } = e;
    void _ts;
    void _c;
    return JSON.parse(JSON.stringify(rest, (k, v: unknown) => (k === "durationMs" ? "<duration>" : v)).replace(ULID, rename)) as unknown;
  });
}

/** One scripted session: tools, a task list, trimming, read_output, a question answered later, Persian, compaction. */
async function scriptedSession(): Promise<{ kit: Kit; sessionId: string }> {
  resetCallIds();
  const kit = await makeKit(fake, { limits: { contextBudget: 2_600, context: { trimChars: 500 } }, passport: { tier: "fast" } });
  kits.push(kit);
  const turns = [
    calls({ name: "task_list", args: { items: [{ text: "Look", state: "in_progress" }, { text: "Fix", state: "pending" }] } }),
    calls({ name: "echo", args: { text: "a" } }, { name: "big", args: { chars: 3_000, tag: "first" } }),
    calls({ name: "read_output", args: { callId: "call_3", offset: 300, limit: 200 } }),
    say("Looked at it; one question next."),
    calls({ name: "ask_user", args: { question: "Fix it the short way?", options: ["yes", "no"] } }),
    say("باشه، با روش کوتاه درستش کردم."),
    ...[1, 2, 3, 4, 5, 6].map((n) => calls({ name: "big", args: { chars: 1_200, tag: `later${n}` } })),
    say("All done."),
  ];
  fake.load({ turns });
  const model = { accountId: kit.accountId, modelKey: "fake-model" };
  const first = await kit.agent.run({ action: "start", title: "replay", model, folders: ["C:/work/replay"], mode: "manual", text: "Fix the build, please" }, { onQuestion: "stop" });
  await kit.agent.run({ action: "send", sessionId: first.sessionId, text: "لطفاً درستش کن" }, { onQuestion: "stop" });
  const asked = await kit.agent.run({ action: "send", sessionId: first.sessionId, text: "Go on" }, { onQuestion: "stop" });
  expect(asked.outcome.status).toBe("needs_user");
  await kit.agent.run({ action: "answer", sessionId: first.sessionId, text: "yes" }, { onQuestion: "stop" });
  const last = await kit.agent.run({ action: "send", sessionId: first.sessionId, text: "Now the rest" }, { onQuestion: "stop" });
  expect(last.outcome.status).toBe("done");
  return { kit, sessionId: first.sessionId };
}

describe("proof: scripted sessions replay identically", () => {
  it("the same script through the fake gives the same log twice, event by event", async () => {
    const a = await scriptedSession();
    const b = await scriptedSession();
    const ea = a.kit.opened.events.read(a.sessionId);
    const eb = b.kit.opened.events.read(b.sessionId);
    const na = normalise(ea);
    const nb = normalise(eb);
    expect(nb.length).toBe(na.length);
    for (let i = 0; i < na.length; i++) expect(nb[i], `event ${i} (${ea[i]?.type})`).toEqual(na[i]);
    // The session really exercised what the comparison is meant to cover.
    const kinds = new Set(ea.map((e) => e.type));
    for (const t of ["tasklist.changed", "context.trimmed", "context.compacted", "question.asked", "question.answered", "usage.recorded", "message.model.delta"]) expect(kinds.has(t as never), t).toBe(true);
    const compactions = ea.filter((e) => e.type === "context.compacted").map((e) => (e.payload as { step: string }).step);
    report(`replay: ${na.length} events compared one by one, identical; types ${kinds.size}; compactions ${compactions.join(",")}; ids renamed consistently: ${new Set(JSON.stringify(na).match(/<id \d+>/g)).size}`);
  });
});

describe("proof: a long session stays inside a small budget with its pinned items kept", () => {
  it("60 turns, each with a large tool result, in a 3,000-token budget", async () => {
    const BUDGET = 3_000;
    const TURNS = 60;
    const estimates: number[] = [];
    const kit = await makeKit(fake, { limits: { contextBudget: BUDGET }, onRequest: (r) => estimates.push(r.estimatedTokens) });
    kits.push(kit);
    const turns = [];
    for (let t = 1; t <= TURNS; t++) turns.push(calls({ name: "big", args: { chars: 1_400, tag: t === 2 ? "PIN-BETA" : `turn${t}` } }), say(`Turn ${t} done.`));
    fake.load({ turns });
    const model = { accountId: kit.accountId, modelKey: "fake-model" };
    const first = await kit.agent.run({ action: "start", title: "long", model, folders: ["C:/work/long"], mode: "manual", text: "PIN-ALPHA: keep this task in view. Turn 1." }, { onQuestion: "stop" });
    const sessionId = first.sessionId;
    const firstUser = SessionView.from(kit.opened.events.read(sessionId)).entries.find((e) => e.kind === "user");
    kit.agent.touchItem(sessionId, firstUser?.id ?? "", "pinned");
    for (let t = 2; t <= TURNS; t++) {
      const r = await kit.agent.run({ action: "send", sessionId, text: `Turn ${t}: carry on.` }, { onQuestion: "stop" });
      expect(r.outcome.status, `${r.outcome.detail} at turn ${t}; first request ${estimates[0]}`).toBe("done");
      if (t === 2) kit.agent.touchItem(sessionId, "r:call_2", "pinned");
    }
    const events = kit.opened.events.read(sessionId);
    const reported = events.filter((e) => e.type === "usage.recorded").map((e) => (e.payload as { tokensIn: number }).tokensIn);
    const lastBody = fake.requests.at(-1)?.body ?? "";
    const compactions = events.filter((e) => e.type === "context.compacted").map((e) => (e.payload as { step: string }).step);
    const requests = bodies(fake).length;
    expect(requests).toBe(TURNS * 2);
    expect(Math.max(...estimates)).toBeLessThanOrEqual(BUDGET);
    expect(lastBody).toContain("PIN-ALPHA: keep this task in view");
    expect(lastBody).toContain("PIN-BETA lorem ipsum");
    expect(lastBody).not.toContain("turn3 lorem ipsum");
    expect(() => kit.agent.touchItem(sessionId, "r:no-such-call", "pinned")).toThrow(/There is no context item "r:no-such-call"/);
    // Without the context manager the last request would hold every result.
    const unmanaged = 1_400 * TURNS;
    report(
      `long session: budget ${BUDGET} tokens, ${TURNS} turns, ${requests} requests; largest request estimated ${Math.max(...estimates)} tokens, ` +
        `largest reported by the fake ${Math.max(...reported)} tokens; last request ${lastBody.length} bytes (the results alone would be ${unmanaged} characters unmanaged); ` +
        `compactions: ${compactions.filter((c) => c === "drop_stale").length} drop_stale, ${compactions.filter((c) => c === "summarise").length} summarise; pinned PIN-ALPHA and PIN-BETA present in the last request`,
    );
    const errs = estimates.map((e, i) => (e - (reported[i] ?? e)) / (reported[i] ?? e));
    report(`estimator vs fake usage (English + code, ${errs.length} requests): mean ${(100 * mean(errs)).toFixed(1)} %, min ${(100 * Math.min(...errs)).toFixed(1)} %, max ${(100 * Math.max(...errs)).toFixed(1)} % (positive: the estimate is higher)`);
  });

  it("the estimator on a Persian session", async () => {
    const estimates: number[] = [];
    const kit = await makeKit(fake, { onRequest: (r) => estimates.push(r.estimatedTokens) });
    kits.push(kit);
    const fa = "این یک متن فارسی برای سنجش است که چند بار تکرار می‌شود. ";
    fake.load({ turns: [1, 2, 3, 4, 5].flatMap((n) => [calls({ name: "echo", args: { text: fa.repeat(20 * n) } }), say(fa.repeat(5))]) });
    const model = { accountId: kit.accountId, modelKey: "fake-model" };
    const { sessionId } = await kit.agent.run({ action: "start", title: "fa", model, folders: [], mode: "manual", text: fa }, { onQuestion: "stop" });
    for (let i = 0; i < 4; i++) await kit.agent.run({ action: "send", sessionId, text: fa.repeat(3) }, { onQuestion: "stop" });
    const reported = kit.opened.events.read(sessionId).filter((e) => e.type === "usage.recorded").map((e) => (e.payload as { tokensIn: number }).tokensIn);
    const errs = estimates.map((e, i) => (e - (reported[i] ?? e)) / (reported[i] ?? e));
    report(`estimator vs fake usage (Persian, ${errs.length} requests): mean ${(100 * mean(errs)).toFixed(1)} %, min ${(100 * Math.min(...errs)).toFixed(1)} %, max ${(100 * Math.max(...errs)).toFixed(1)} %`);
  });
});

describe("performance", () => {
  it("the loop's overhead per step, and resuming a 5,000-event session", { timeout: 180_000 }, async () => {
    const STEPS = 1_000;
    const kit = await makeKit(fake, { limits: { stepCeiling: 2_000 } });
    kits.push(kit);
    const turns = [];
    for (let i = 0; i < STEPS; i++) turns.push(calls({ name: "echo", args: { text: `step ${i}` } }));
    turns.push(say("Done."));
    fake.load({ turns });
    const model = { accountId: kit.accountId, modelKey: "fake-model" };
    const t0 = performance.now();
    const { sessionId, outcome } = await kit.agent.run({ action: "start", title: "perf", model, folders: [], mode: "manual", text: "Many quick steps" }, { onQuestion: "stop" });
    const wall = performance.now() - t0;
    expect(outcome.status).toBe("done");
    const reqs = fake.requests.filter((r) => r.path.endsWith("/chat/completions"));
    const gaps: number[] = [];
    for (let i = 1; i < reqs.length; i++) {
      const prev = reqs[i - 1];
      const next = reqs[i];
      if (prev?.closedAt !== undefined && next) gaps.push(next.receivedAt - prev.closedAt);
    }
    const events = kit.opened.events.count(sessionId);
    report(`loop overhead per step (the fake's response end → the next request at the fake, instant tool, ${gaps.length} steps): median ${median(gaps).toFixed(2)} ms, p95 ${pct(gaps, 0.95).toFixed(2)} ms, max ${Math.max(...gaps).toFixed(2)} ms; whole run ${(wall / 1000).toFixed(1)} s, ${events} events`);
    expect(events).toBeGreaterThanOrEqual(5_000);

    // Resume: a new agent (a restarted core) reads the log, rebuilds the state and sends the next request.
    const times: { read: number; project: number; toRequest: number }[] = [];
    for (let i = 0; i < 5; i++) {
      fake.load({ turns: [say("Resumed answer.")] });
      const a = performance.now();
      const rows = kit.opened.events.read(sessionId);
      const b = performance.now();
      SessionView.from(rows);
      const c = performance.now();
      const fresh = kit.restart();
      const done = fresh.run({ action: "send", sessionId, text: "One more" }, { onQuestion: "stop" });
      await waitUntil(() => fake.requests.length > 0);
      const sentAt = fake.requests[0]?.receivedAt ?? 0;
      await done;
      times.push({ read: b - a, project: c - b, toRequest: sentAt - c });
    }
    report(
      `resume of a ${events}+ event session (5 runs): read ${times.map((t) => t.read.toFixed(0)).join("/")} ms, rebuild the state ${times.map((t) => t.project.toFixed(0)).join("/")} ms, ` +
        `new agent to the next request at the provider ${times.map((t) => t.toRequest.toFixed(0)).join("/")} ms (median ${median(times.map((t) => t.read + t.project + t.toRequest)).toFixed(0)} ms in all)`,
    );
  });
});

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: number[]): number => pct(xs, 0.5);
function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? 0;
}
async function waitUntil(check: () => boolean): Promise<void> {
  const until = Date.now() + 30_000;
  while (!check()) {
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 1));
  }
}
