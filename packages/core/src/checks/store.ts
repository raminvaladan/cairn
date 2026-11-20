/**
 * The checks the person confirmed for an environment (brief §5.7: "confirms them with the user once"), stored as a
 * setting per environment (D-P8-02). A setting, not an event: it belongs to the project, not to one session's work;
 * each task records the checks it used in its own `done.defined` event, so the log alone still says what ran and why.
 */
import { SettingsService, type OpenedDatabase } from "@cairn/db";
import { CheckSpec, type ChecksView } from "@cairn/protocol";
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
  new SettingsService(opened.db).set(key(environmentId), value);
  return value;
}

export function checksView(opened: OpenedDatabase, environmentId: string | null, folder: string): ChecksView {
  const d = detectChecks(folder);
  const c = environmentId ? confirmedChecks(opened, environmentId) : undefined;
  return { environmentId, detected: d.detected, confirmed: c ? c.checks : null, ...(c ? { confirmedAt: c.confirmedAt } : {}), manager: d.manager };
}
