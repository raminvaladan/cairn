/**
 * The checks the person confirmed for an environment (brief §5.7: "confirms them with the user once"), stored as a
 * setting per environment (D-P8-02). A setting, not an event: it belongs to the project, not to one session's work;
 * each task records the checks it used in its own `done.defined` event, so the log alone still says what ran and why.
 */
import { createHash } from "node:crypto";
import { SettingsService, type OpenedDatabase } from "@cairn/db";
import { CheckSpec, type ChecksView, type EventPayload, type TimingSuggestion } from "@cairn/protocol";
import { CHECK_ORDER, detectChecks } from "./detect.js";

const key = (environmentId: string): string => `checks.environment.${environmentId}`;

export interface Confirmed {
  checks: CheckSpec[];
  confirmedAt: string;
}

export function confirmedChecks(opened: OpenedDatabase, environmentId: string): Confirmed | undefined {
  const raw = new SettingsService(opened.db).get(key(environmentId)) as { checks?: unknown; confirmedAt?: unknown } | undefined;
  if (!raw || !Array.isArray(raw.checks) || typeof raw.confirmedAt !== "string") return undefined;
  const checks = raw.checks.map((c) => CheckSpec.safeParse(c)).filter((r) => r.success).map((r) => r.data);
  return { checks, confirmedAt: raw.confirmedAt };
}

export function confirmChecks(opened: OpenedDatabase, environmentId: string, checks: readonly CheckSpec[]): Confirmed {
  // SP2: a timing-sensitive mark the person set stays when the same check is confirmed again without saying otherwise.
  const before = confirmedChecks(opened, environmentId)?.checks ?? [];
  const kept = checks.map((c) => {
    const old = before.find((b) => b.kind === c.kind && b.command === c.command);
    return c.timingSensitive === undefined && old?.timingSensitive ? { ...c, timingSensitive: true } : c;
  });
  // One per kind, in run order: a second "test" would be ambiguous on the card.
  const byKind = new Map(kept.map((c) => [c.kind, c]));
  const ordered = CHECK_ORDER.flatMap((k) => (byKind.has(k) ? [byKind.get(k)!] : []));
  const value: Confirmed = { checks: ordered, confirmedAt: new Date().toISOString() };
  new SettingsService(opened.db).set(key(environmentId), value);
  return value;
}

/** SP2: the person marks a confirmed check timing-sensitive, or takes the mark off (only theirs to set). */
export function markCheck(opened: OpenedDatabase, environmentId: string, kind: CheckSpec["kind"], timingSensitive: boolean): Confirmed {
  const c = confirmedChecks(opened, environmentId);
  if (!c || !c.checks.some((x) => x.kind === kind)) throw new Error("Only a confirmed check can be marked. Confirm the project's checks first. Cairn did nothing.");
  const checks = c.checks.map((x): CheckSpec => {
    if (x.kind !== kind) return x;
    const { kind: k, command, source } = x;
    return { kind: k, command, source, ...(timingSensitive ? { timingSensitive: true } : {}) };
  });
  const value: Confirmed = { checks, confirmedAt: c.confirmedAt };
  const settings = new SettingsService(opened.db);
  opened.db.transaction(() => {
    settings.set(key(environmentId), value);
    if (timingSensitive) settings.set(timingKey(environmentId, checks.find((check) => check.kind === kind)!), { answered: true });
  });
  return value;
}

type Observation = {
  ok: boolean;
  durationMs: number;
  fingerprint?: string | undefined;
  machine: EventPayload<"check.started">["machine"];
  timeout: boolean;
};

type TimingState = { reason?: string; answered?: boolean; last?: Observation };
const timingKey = (environmentId: string, check: Pick<CheckSpec, "kind" | "command">): string =>
  `checks.timing.${environmentId}.${check.kind}.${createHash("sha256").update(check.command).digest("hex")}`;

function timingState(settings: SettingsService, environmentId: string, check: Pick<CheckSpec, "kind" | "command">): TimingState {
  return (settings.get(timingKey(environmentId, check)) as TimingState | undefined) ?? {};
}

function suggestedReason(current: Observation, last: Observation | undefined): string | undefined {
  if (current.timeout) return "Cairn stopped this check when it ran past its time limit.";
  if (!last) return undefined;
  const a = current.machine;
  const b = last.machine;
  const conditionsChanged = a && b && (a.onBattery !== b.onBattery || Math.abs(a.cpuPercent - b.cpuPercent) >= 25 || Math.abs(a.freeMemMiB - b.freeMemMiB) >= 1024);
  if (conditionsChanged && current.fingerprint && current.fingerprint === last.fingerprint && current.ok !== last.ok) {
    return "The check passed and failed on the same project state under different machine conditions.";
  }
  const fast = Math.min(current.durationMs, last.durationMs);
  const slow = Math.max(current.durationMs, last.durationMs);
  if (current.ok && last.ok && fast > 0 && slow >= fast * 3 && slow - fast >= 1000) return "Two successful runs varied in duration by at least three times.";
  return undefined;
}

export function considerTiming(opened: OpenedDatabase, environmentId: string, candidate: Pick<CheckSpec, "kind" | "command">, input: string | Observation): boolean {
  const check = confirmedChecks(opened, environmentId)?.checks.find((c) => c.kind === candidate.kind && c.command === candidate.command);
  if (!check || check.timingSensitive) return false;
  const settings = new SettingsService(opened.db);
  const state = timingState(settings, environmentId, check);
  if (state.answered || state.reason) return false;
  const reason = typeof input === "string" ? input : suggestedReason(input, state.last);
  settings.set(timingKey(environmentId, check), reason ? { reason } : { last: input });
  return reason !== undefined;
}

export function answerTiming(opened: OpenedDatabase, environmentId: string, check: Pick<CheckSpec, "kind" | "command">, accept: boolean): void {
  const settings = new SettingsService(opened.db);
  const stillConfirmed = confirmedChecks(opened, environmentId)?.checks.some((c) => c.kind === check.kind && c.command === check.command && !c.timingSensitive);
  if (!stillConfirmed || !timingState(settings, environmentId, check).reason) throw new Error("This timing suggestion is no longer open. Refresh the project's checks.");
  if (accept) markCheck(opened, environmentId, check.kind, true);
  else settings.set(timingKey(environmentId, check), { answered: true });
}

export function checksView(opened: OpenedDatabase, environmentId: string | null, folder: string): ChecksView {
  const d = detectChecks(folder);
  const c = environmentId ? confirmedChecks(opened, environmentId) : undefined;
  const settings = new SettingsService(opened.db);
  const timingSuggestions: TimingSuggestion[] = [];
  if (environmentId && c) for (const check of c.checks) {
    const state = timingState(settings, environmentId, check);
    if (state.reason && !state.answered && !check.timingSensitive) timingSuggestions.push({ kind: check.kind, command: check.command, reason: state.reason });
  }
  return { environmentId, detected: d.detected, ...(timingSuggestions.length > 0 ? { timingSuggestions } : {}), confirmed: c ? c.checks : null, ...(c ? { confirmedAt: c.confirmedAt } : {}), manager: d.manager };
}
