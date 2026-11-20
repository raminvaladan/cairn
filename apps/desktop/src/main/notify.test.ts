/** P8 — the work-ended notification: when it is shown, what it says, and that the log never gets the title. */
import { describe, expect, it } from "vitest";
import type { RunOutcome } from "@cairn/protocol";
import { notifyWaiting, notifyWorkEnded, waitingWords, workEndedWords, type NotifyDeps } from "./notify.js";

const outcome = (status: RunOutcome["status"], reason = "stop"): RunOutcome => ({ status, reason, steps: 1 });

function deps(o: { focused?: boolean; enabled?: boolean } = {}) {
  const shown: { title: string; body: string }[] = [];
  const logs: Record<string, unknown>[] = [];
  const d: NotifyDeps = {
    anyWindowFocused: () => o.focused ?? false,
    enabled: () => Promise.resolve(o.enabled ?? true),
    titleOf: () => Promise.resolve("Fix the login bug"),
    show: (w) => {
      shown.push(w);
      return true;
    },
    focus: () => undefined,
    log: (f) => logs.push(f),
  };
  return { d, shown, logs };
}

describe("work-ended notification", () => {
  it("is shown when no window is in front, in plain words, and the log has no title", async () => {
    const { d, shown, logs } = deps();
    await notifyWorkEnded(d, "S", outcome("failed", "checks_failed"));
    expect(shown).toEqual([{ title: "Cairn Code: work ended, not done", body: "Fix the login bug: the checks still fail. The proof card shows what failed." }]);
    expect(logs).toEqual([{ status: "failed", notified: true, why: "shown" }]);
    expect(JSON.stringify(logs)).not.toContain("login");
  });
  it("is not shown while the window is in front, when turned off, or for a run the person stopped", async () => {
    for (const [o, out] of [[{ focused: true }, outcome("done")], [{ enabled: false }, outcome("done")], [{}, outcome("cancelled", "cancelled")]] as const) {
      const { d, shown } = deps(o);
      await notifyWorkEnded(d, "S", out);
      expect(shown).toEqual([]);
    }
  });
  it("says done, waiting and stopped in words", () => {
    expect(workEndedWords("A", outcome("done")).body).toBe("A: done.");
    expect(workEndedWords("", outcome("needs_user")).title).toBe("Cairn Code: waiting for you");
    expect(workEndedWords("x".repeat(80), outcome("stopped")).body.length).toBeLessThan(110);
  });
});

describe("Q1: the notification when the work really stopped (items 32.8, 26.4)", () => {
  it("a question for you, with the question's own words; the log has neither the title nor the question", async () => {
    const { d, shown, logs } = deps();
    await notifyWaiting(d, "S", { kind: "question", text: "Which database should the app use?" });
    expect(shown).toEqual([{ title: "Cairn Code: a question for you", body: "Fix the login bug: Which database should the app use?" }]);
    expect(logs).toEqual([{ status: "waiting", kind: "question", notified: true, why: "shown" }]);
    expect(JSON.stringify(logs)).not.toMatch(/database|login/);
  });
  it("not while the window is in front, nor when turned off; permission and held check in their own words", async () => {
    for (const o of [{ focused: true }, { enabled: false }]) {
      const { d, shown } = deps(o);
      await notifyWaiting(d, "S", { kind: "question", text: "Q?" });
      expect(shown).toEqual([]);
    }
    expect(waitingWords("A", { kind: "permission", text: "Cairn needs permission to run run_command." }).title).toBe("Cairn Code: waiting for your permission");
    expect(waitingWords("A", { kind: "hold", text: "test is held" }).title).toBe("Cairn Code: a check waits for you");
  });
});
