/**
 * The proof card (brief §5.7, §6.2 principle 1), built by code from the log and nothing else (P8). Every line on it
 * points at an event: the files from `file.changed`, each check from its last `check.result` in the task (with the
 * `check.started` that names its command), the rounds from `verify.ended`, the verdict from `done.defined`. The model's
 * words are never read here, so a reply that says "all tests pass" changes nothing on the card.
 *
 * A check that defines done or is confirmed for the project, and has no result in the task, is `not_run`; one the person
 * stopped, or that ran past its limit, is `stopped`. Neither is ever counted as passed.
 *
 * The screenshot (P10, D-P10-06): a card carries one only where it shows the result. That is the last screenshot the
 * browser pane took in the task **after the task's last file change** (a card is written only for a task that changed
 * files); one taken before a later change shows a state that no longer exists, so it is not attached. No screenshot is ever
 * made up for a card: without one, the card says none was taken. Since P13 (D-P13-07) the app takes one itself when the
 * pane shows a page of this machine as the task ends (`proof.screenshot`); the model no longer has to ask.
 */
import { claimsOf, claimWhy, type CheckKind, type EventPayload, type Pauses, type StoredEvent, type WaitReason } from "@cairn/protocol";
import { CHECK_ORDER } from "../checks/detect.js";
import { conditionsWords, contractOf } from "./contract.js";

export type ProofCard = EventPayload<"proof.card">;

/**
 * P14b: how many times the events waited for the connection, a provider or a sign-in, and for how long (from each wait's
 * `connection.resumed`; a wait still open is counted with no time yet). Undefined when there was none.
 */
export function pausesOf(events: readonly StoredEvent[], fromSeq = 0): Pauses | undefined {
  const by = new Map<WaitReason, { count: number; totalMs: number }>();
  for (const e of events) {
    if (e.seq < fromSeq) continue;
    if (e.type === "connection.waiting") {
      const r = by.get(e.payload.reason) ?? { count: 0, totalMs: 0 };
      r.count++;
      by.set(e.payload.reason, r);
    } else if (e.type === "connection.resumed") {
      const r = by.get(e.payload.reason) ?? { count: 0, totalMs: 0 };
      r.totalMs += e.payload.waitedMs;
      by.set(e.payload.reason, r);
    }
  }
  return mergePauses([[...by].map(([reason, r]) => ({ reason, ...r }))]);
}

/** Adds pauses together (an orchestrated task: the leader's and every worker's). */
export function mergePauses(lists: readonly (Pauses | Pauses["byReason"] | undefined)[]): Pauses | undefined {
  const by = new Map<WaitReason, { count: number; totalMs: number }>();
  for (const l of lists) {
    if (!l) continue;
    for (const x of Array.isArray(l) ? l : l.byReason) {
      const r = by.get(x.reason) ?? { count: 0, totalMs: 0 };
      r.count += x.count;
      r.totalMs += x.totalMs;
      by.set(x.reason, r);
    }
  }
  const byReason = [...by].filter(([, r]) => r.count > 0).map(([reason, r]) => ({ reason, count: r.count, totalMs: Math.round(r.totalMs) }));
  if (byReason.length === 0) return undefined;
  return { count: byReason.reduce((n, r) => n + r.count, 0), totalMs: byReason.reduce((n, r) => n + r.totalMs, 0), byReason };
}

/** Where the current task began: its first turn that was not the verify loop's own (a person's message, a queued one). */
export function taskStartSeq(events: readonly StoredEvent[]): number {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "turn.started" && e.payload.trigger !== "check_failed" && e.payload.trigger !== "resume" && e.payload.trigger !== "checks_now") return e.seq;
  }
  return 0;
}

export function proofCard(
  events: readonly StoredEvent[],
  o: {
    fromSeq: number;
    /** Kinds confirmed for the project: listed even when they did not run, so "not run" is said, not hidden. */
    confirmed?: readonly CheckKind[];
    /** Real added/removed for a file from its first and last hash in the task, when both sides can be read. */
    stat?: (path: string, beforeHash: string | null, afterHash: string) => { added: number; removed: number } | undefined;
  },
): ProofCard {
  const task = events.filter((e) => e.seq >= o.fromSeq);
  const started = new Map<string, { kind: CheckKind; command: string }>();
  const results = new Map<CheckKind, { e: Extract<StoredEvent, { type: "check.result" }>; command: string; machine?: EventPayload<"check.started">["machine"] }>();
  // SP2 (item 22.2): how many times each check ran in the task, and the conditions of each run.
  const runs = new Map<CheckKind, number>();
  const machineOf = new Map<string, EventPayload<"check.started">["machine"]>();
  let lastSaid: string | undefined;
  const files = new Map<string, { first: string | null; last: string; added: number; removed: number }>();
  let done: CheckKind[] | undefined;
  let rounds = 0;
  let ceiling: number | undefined;
  let lastChange = -1;
  let shot: { seq: number; ref: string; auto?: boolean } | undefined;
  // SP1: how the test check ran (affected rounds, the whole suite at the end).
  let machineWarning: string | undefined;
  const scope = { affectedRuns: 0, affectedFiles: 0, wholeRuns: 0, last: undefined as "affected" | "whole" | "final" | undefined, any: false };
  for (const e of task) {
    switch (e.type) {
      case "tool.result":
        if (e.payload.ok && e.payload.screenshotRef) shot = { seq: e.seq, ref: e.payload.screenshotRef };
        break;
      case "proof.screenshot":
        // P13 (D-P13-07): the app's own screenshot after the task's last change.
        shot = { seq: e.seq, ref: e.payload.screenshotRef, auto: true };
        break;
      case "file.changed": {
        if (e.turnId === null) break; // a person's revert between tasks is not this task's work
        lastChange = e.seq;
        const f = files.get(e.payload.path);
        if (f) files.set(e.payload.path, { ...f, last: e.payload.afterHash, added: f.added + e.payload.added, removed: f.removed + e.payload.removed });
        else files.set(e.payload.path, { first: e.payload.beforeHash, last: e.payload.afterHash, added: e.payload.added, removed: e.payload.removed });
        break;
      }
      case "done.defined":
        done = e.payload.checks.map((c) => c.kind);
        break;
      case "message.model.completed": {
        const text = (e.payload.content ?? []).filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("");
        if (text.trim()) lastSaid = text;
        break;
      }
      case "check.started":
        // SP2: a run of the criteria's named tests is read by contractOf, not as the project's test check.
        if (e.payload.scope === "criteria") break;
        started.set(e.payload.checkId, { kind: e.payload.kind, command: e.payload.command });
        machineOf.set(e.payload.checkId, e.payload.machine);
        if (e.payload.machine?.warning) machineWarning = e.payload.machine.warning;
        if (e.payload.kind === "test" && e.payload.scope) {
          scope.any = true;
          scope.last = e.payload.scope;
          if (e.payload.scope === "affected") {
            scope.affectedRuns++;
            scope.affectedFiles = Math.max(scope.affectedFiles, e.payload.affectedFiles ?? 0);
          } else scope.wholeRuns++;
        }
        break;
      case "check.result": {
        const s = started.get(e.payload.checkId);
        if (s) {
          results.set(s.kind, { e, command: s.command, machine: machineOf.get(e.payload.checkId) });
          if (!e.payload.notRerun) runs.set(s.kind, (runs.get(s.kind) ?? 0) + 1);
        }
        break;
      }
      case "verify.ended":
        rounds = Math.max(rounds, e.payload.round);
        ceiling = e.payload.ceiling;
        break;
      default:
        break;
    }
  }

  const kinds = new Set<CheckKind>([...(o.confirmed ?? []), ...(done ?? []), ...results.keys()]);
  const line = (kind: CheckKind): ProofCard["checks"][number] => {
    const r = results.get(kind);
    if (!r) return { kind, result: "not_run" };
    const p = r.e.payload;
    const conditions = p.notRerun ? undefined : conditionsWords(r.machine);
    const base = { kind, command: r.command, exitCode: p.exitCode, durationMs: p.durationMs, seq: r.e.seq, ...(p.unit ? { unit: p.unit } : {}), countsFound: p.countsFound ?? true, runs: runs.get(kind) ?? 0, at: r.e.ts, ...(conditions ? { conditions } : {}) };
    if (p.stopped) return { ...base, result: "stopped" };
    // SP1: a failed run that stopped at its first failure counted only what ran before it; the card says so.
    const early = !p.ok && p.stoppedEarly ? { stoppedEarly: p.stoppedEarly } : p.notRerun ? { notRerun: p.notRerun.at } : {};
    return { ...base, ...early, result: { ok: p.ok, passed: p.counts.passed, failed: p.counts.failed, skipped: p.counts.skipped } };
  };
  const checks = CHECK_ORDER.filter((k) => k !== "build" && kinds.has(k)).map(line);
  if (kinds.has("build")) checks.push(line("build"));
  const buildLine = kinds.has("build") ? line("build") : undefined;
  const build: ProofCard["build"] = buildLine && typeof buildLine.result === "object" ? { ok: buildLine.result.ok } : "not_run";

  let verdict: NonNullable<ProofCard["verdict"]>;
  if (!done || done.length === 0) verdict = "not_verified";
  else verdict = done.every((k) => { const r = line(k).result; return typeof r === "object" && r.ok; }) ? "done" : "failed";
  // SP2 (item 22.4): the contract is the formal list. A criterion that failed or was not seen makes the task not done; one
  // with no check keeps it from being "done" green (it reads not verified), whatever the checks say.
  const contract = contractOf(task);
  if (contract && verdict !== "failed") {
    if (contract.criteria.some((c) => c.state === "failed" || c.state === "not_seen" || c.state === "not_run")) verdict = "failed";
    else if (verdict === "done" && contract.criteria.some((c) => c.state === "no_check")) verdict = "not_verified";
  }
  const said = lastSaid ? saidAndSeen(lastSaid, checks) : [];
  // SP2 (22.3): the separate checker's last report in the task. A disagreement it still holds keeps the card from
  // "done" (the loop sends it back first; the card says it when the loop stopped); an error is said, never counted.
  const checker = task.findLast((e): e is Extract<StoredEvent, { type: "checker.reported" }> => e.type === "checker.reported")?.payload;
  if (checker && !checker.error && checker.verdicts.some((x) => !x.met) && verdict === "done") verdict = "failed";

  const fileStats = [...files].map(([path, f]) => ({ path, ...(o.stat?.(path, f.first, f.last) ?? { added: f.added, removed: f.removed }) }));
  const pauses = pausesOf(task);
  // Q1: decisions taken in the task without the person's answer (assumptions, and questions that went on by default).
  const decisions: NonNullable<ProofCard["decisions"]> = [];
  const asks = new Map<string, Extract<StoredEvent, { type: "ask.opened" }>["payload"]>();
  for (const e of task) {
    if (e.type === "assumption.made") decisions.push({ kind: "assumption", question: e.payload.question, answer: e.payload.assumed });
    else if (e.type === "assumption.changed") {
      const a = task.find((x) => x.type === "assumption.made" && x.payload.assumptionId === e.payload.assumptionId);
      const d = a?.type === "assumption.made" ? decisions.find((x) => x.kind === "assumption" && x.question === a.payload.question && x.answer === a.payload.assumed) : undefined;
      if (d) d.changedTo = e.payload.to;
    } else if (e.type === "ask.opened") asks.set(e.payload.askId, e.payload);
    else if (e.type === "ask.answered" && e.payload.by === "default") {
      const a = asks.get(e.payload.askId);
      for (const ans of e.payload.answers) decisions.push({ kind: "default", question: a?.questions.find((q) => q.id === ans.questionId)?.text ?? ans.questionId, answer: ans.text });
    }
  }
  return {
    ...(decisions.length > 0 ? { decisions: decisions.slice(0, 64) } : {}),
    ...(pauses ? { pauses } : {}),
    ...(contract ? { contract } : {}),
    ...(checker ? { checker } : {}),
    ...(said.length > 0 ? { said } : {}),
    files: [...files.keys()],
    checks,
    build,
    verdict,
    fileStats,
    rounds,
    ...(machineWarning ? { machineWarning } : {}),
    ...(scope.any && scope.affectedRuns > 0 ? { testScope: { affectedRuns: scope.affectedRuns, affectedFiles: scope.affectedFiles, wholeRuns: scope.wholeRuns, wholeAtEnd: scope.last === "final" } } : {}),
    ...(ceiling !== undefined ? { ceiling } : {}),
    ...(shot && shot.seq > lastChange ? { screenshotRef: shot.ref, ...(shot.auto ? { screenshotAuto: true } : {}) } : {}),
    fromSeq: o.fromSeq,
  };
}

/**
 * SP2 (items 22.2, 22.4): the model's final report beside what Cairn saw. A claim about tests is compared with the test
 * check's counts on this card (Cairn's own run); any other number is supported only when it names its sample and, for a
 * time or a size, its conditions. Nothing here trusts the model's words: they are only compared.
 */
export function saidAndSeen(text: string, checks: ProofCard["checks"]): NonNullable<ProofCard["said"]> {
  const test = checks.find((c) => c.kind === "test");
  const r = test && typeof test.result === "object" ? test.result : undefined;
  return claimsOf(text).map((c) => {
    const base = { text: c.text.slice(0, 400) };
    if (c.kind === "number") {
      const why = claimWhy(c);
      return { ...base, kind: "number" as const, supported: !why, ...(why ? { why } : {}) };
    }
    if (!test || !r) return { ...base, kind: "tests" as const, supported: false, why: "No test ran in this task, so Cairn did not see it.", seen: test?.result === "stopped" ? "the test check was stopped" : "no test run" };
    const seen = `Cairn's run: ${r.passed} passed, ${r.failed} failed (exit ${test.exitCode ?? "?"})`;
    let supported: boolean;
    if (c.failing) supported = !r.ok || r.failed > 0;
    else if (c.passed !== undefined) supported = r.ok && r.failed === 0 && r.passed === c.passed;
    else supported = r.ok && r.failed === 0;
    return { ...base, kind: "tests" as const, supported, ...(supported ? {} : { why: "It does not match what Cairn saw." }), seen };
  });
}
