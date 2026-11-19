/**
 * SP1 — the screen's projection of Cairn's measurements: a check row's scope, expected time, the command as run, the
 * first failure and the machine's warning; a command row's expected time while it runs; the proof card's lines.
 */
import { describe, expect, it } from "vitest";
import type { EventPayload, StoredEvent } from "@cairn/protocol";
import { Timeline, expectedWords, runningDuration, scopeWords, type CheckRow, type ToolRow } from "./timeline";
import { resultWords, scopeLineWords } from "../frame/ProofCard";

let seq = 0;
const SID = "01JAAAAAAAAAAAAAAAAAAAAAAA";
function ev(type: string, payload: unknown, extra: Partial<StoredEvent> = {}): StoredEvent {
  return { id: `E${String(seq).padStart(25, "0")}`, sessionId: SID, seq: seq++, type, v: 1, ts: new Date(1_700_000_000_000 + seq * 1000).toISOString(), turnId: "T", stepId: null, parentId: null, payload, checksum: "x", ...extra } as StoredEvent;
}
const created = () => ev("session.created", { environmentId: SID, folders: ["C:/p"], title: "t", mode: "manual", modelId: "m1" });

describe("SP1 on screen", () => {
  it("a check row carries how it ran, what it takes here, the first failure and the machine's warning", () => {
    seq = 0;
    const warning = "Measured not on mains power (battery status 1): timings not trustworthy.";
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("check.started", { checkId: "k1", kind: "test", command: "npm run test", round: 1, scope: "affected", affectedFiles: 1, ran: 'npx --no-install vitest related "src/a.ts" --run --passWithNoTests --bail=1', bail: "--bail=1", machine: { onBattery: true, cpuPercent: 20, freeMemMiB: 8000, totalMemMiB: 16000, warning } }, { stepId: "S1" }),
      ev("check.result", { checkId: "k1", ok: false, exitCode: 1, counts: { passed: 0, failed: 1, skipped: 0 }, durationMs: 900, countsFound: true, unit: "tests", tail: "end", excerpt: " FAIL  src/a.test.ts > x", stoppedEarly: "--bail=1" }, { stepId: "S1" }),
      ev("check.started", { checkId: "k2", kind: "test", command: "npm run test", round: 2, scope: "final", expectedMs: 420_000, expectedRuns: 3 }, { stepId: "S2" }),
    ]);
    const [a, b] = t.rows.filter((r): r is CheckRow => r.kind === "check");
    expect(a).toMatchObject({ scope: "affected", affectedFiles: 1, machineWarning: warning, stoppedEarly: "--bail=1", excerpt: " FAIL  src/a.test.ts > x", state: "failed" });
    expect(a!.ran).toContain("vitest related");
    expect(b).toMatchObject({ scope: "final", expectedMs: 420_000, expectedRuns: 3, state: "running" });
    expect(scopeWords(a!)).toBe("affected tests (1 changed file)");
    expect(scopeWords(b!)).toBe("whole suite, once at the end");
    expect(expectedWords(420_000, 3)).toBe("about 7 min here, last 3 runs");
  });

  it("a command row shows its time against what it took here while it runs, and plainly after", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("tool.call.requested", { callId: "c1", tool: "run_command", input: { command: "pnpm test" }, modelId: "m1" }, { stepId: "S1" }),
      ev("tool.started", { callId: "c1", expectedMs: 420_000, expectedRuns: 3 }, { stepId: "S1" }),
    ]);
    const row = t.rows.find((r): r is ToolRow => r.kind === "tool")!;
    expect(row).toMatchObject({ expectedMs: 420_000, expectedRuns: 3, state: "running" });
    expect(runningDuration(72_000, row.expectedMs, true)).toBe("1 min 12 s of about 7 min");
    expect(runningDuration(72_000, row.expectedMs, false)).toBe("1 min 12 s");
    expect(runningDuration(72_000, undefined, true)).toBe("1 min 12 s");
  });

  it("the proof card's lines: affected and whole runs, a partial count", () => {
    expect(scopeLineWords({ affectedRuns: 2, affectedFiles: 1, wholeRuns: 1, wholeAtEnd: true })).toBe("Affected tests: 1 changed file, 2 times; whole suite: once, at the end.");
    expect(scopeLineWords({ affectedRuns: 1, affectedFiles: 3, wholeRuns: 0, wholeAtEnd: false })).toBe("Affected tests: 3 changed files, once; the whole suite did not run.");
    const line: EventPayload<"proof.card">["checks"][number] = { kind: "test", result: { ok: false, passed: 0, failed: 1, skipped: 0 }, unit: "tests", stoppedEarly: "--bail=1" };
    expect(resultWords(line)).toBe("0 passed · 1 failed · stopped at the first failure");
    const green: EventPayload<"proof.card">["checks"][number] = { kind: "test", result: { ok: true, passed: 5, failed: 0, skipped: 0 }, unit: "tests", notRerun: new Date(2026, 10, 19, 14, 32).toISOString() };
    expect(resultWords(green)).toBe("5 passed · 0 failed · green on this version at 14:32, not re-run");
  });
});

describe("SP1 item 21.5 on screen", () => {
  it("the waiting session says for whose job it waits and how long is left, then how long it waited", () => {
    seq = 0;
    const t = Timeline.from([
      created(),
      ev("turn.started", { trigger: "user" }),
      ev("heavy.waiting", { command: "npm run test", holderSessionId: "01JOTHERSESSION00000000000", holderTitle: "Build the docs", holderCommand: "pnpm run build", leftMs: 180_000 }),
      ev("heavy.acquired", { command: "npm run test", waitedMs: 95_000 }),
    ]);
    const notices = t.rows.filter((r) => r.kind === "notice").map((r) => (r as { text: string; icon: string }).text);
    expect(notices).toEqual([
      "Waiting for pnpm run build in “Build the docs” to finish, about 3 min left, so two heavy jobs do not run together.",
      "Waited 1 min 35 s for another session’s heavy job; npm run test runs now.",
    ]);
  });
});
