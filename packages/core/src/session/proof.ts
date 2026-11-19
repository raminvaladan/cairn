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
import type { CheckKind, EventPayload, Pauses, StoredEvent, WaitReason } from "@cairn/protocol";
import { CHECK_ORDER } from "../checks/detect.js";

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
    if (e.type === "turn.started" && e.payload.trigger !== "check_failed" && e.payload.trigger !== "resume") return e.seq;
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
  const results = new Map<CheckKind, { e: Extract<StoredEvent, { type: "check.result" }>; command: string }>();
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
      case "check.started":
        started.set(e.payload.checkId, { kind: e.payload.kind, command: e.payload.command });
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
        if (s) results.set(s.kind, { e, command: s.command });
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
    const base = { kind, command: r.command, exitCode: p.exitCode, durationMs: p.durationMs, seq: r.e.seq, ...(p.unit ? { unit: p.unit } : {}), countsFound: p.countsFound ?? true };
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

  const fileStats = [...files].map(([path, f]) => ({ path, ...(o.stat?.(path, f.first, f.last) ?? { added: f.added, removed: f.removed }) }));
  const pauses = pausesOf(task);
  return {
    ...(pauses ? { pauses } : {}),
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
