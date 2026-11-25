import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openAndMigrate, type OpenedDatabase } from "@cairn/db";
import { answerTiming, checksView, confirmChecks, considerTiming } from "./store.js";

const env = "test-project";
const check = { kind: "test", command: "node --test", source: "detected" } as const;
const machine = { onBattery: false, cpuPercent: 10, freeMemMiB: 4000, totalMemMiB: 8000 };

let database: OpenedDatabase;
beforeEach(() => {
  database = openAndMigrate(":memory:");
  confirmChecks(database, env, [check]);
});
afterEach(() => database.db.close());

const view = () => checksView(database, env, process.cwd());
const run = { ok: true, durationMs: 600, fingerprint: "same", machine, timeout: false };

describe("Timing recommendations", () => {
  it("suggests a mark after the same state passes and fails under different conditions", () => {
    expect(considerTiming(database, env, check, run)).toBe(false);
    expect(considerTiming(database, env, check, { ...run, ok: false, machine: { ...machine, onBattery: true } })).toBe(true);
    expect(view().timingSuggestions?.[0]?.reason).toContain("same project state");
    expect(view().confirmed?.[0]?.timingSensitive).toBeUndefined();
    answerTiming(database, env, check, true);
    expect(view().confirmed?.[0]?.timingSensitive).toBe(true);
    expect(view().timingSuggestions).toBeUndefined();
  });

  it("honors a refusal even after a timeout, and scopes it to the confirmed command", () => {
    expect(considerTiming(database, env, check, { ...run, ok: false, timeout: true })).toBe(true);
    answerTiming(database, env, check, false);
    expect(considerTiming(database, env, check, { ...run, ok: false, timeout: true })).toBe(false);
    expect(view().confirmed?.[0]?.timingSensitive).toBeUndefined();
    const edited = { ...check, command: "node --test test/" };
    confirmChecks(database, env, [edited]);
    expect(considerTiming(database, env, check, "It measures latency.")).toBe(false);
    expect(considerTiming(database, env, edited, "It measures latency.")).toBe(true);
    expect(() => answerTiming(database, env, check, true)).toThrow("no longer open");
  });

  it("only suggests runtime variation when the runs vary substantially", () => {
    expect(considerTiming(database, env, check, run)).toBe(false);
    expect(considerTiming(database, env, check, { ...run, durationMs: 700 })).toBe(false);
    expect(considerTiming(database, env, check, { ...run, durationMs: 2300 })).toBe(true);
    expect(view().timingSuggestions?.[0]?.reason).toContain("duration");
  });
});
