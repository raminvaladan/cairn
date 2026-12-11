import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopPower } from "./desktop-power.js";

describe("Cairn shutdown plans", () => {
  afterEach(() => vi.useRealTimers());

  it("waits for the correct successful task, then flushes before requesting shutdown", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const power = new DesktopPower(async () => { calls.push("dispatch"); }, () => { calls.push("flush"); });
    const publish = vi.fn();
    expect(power.schedule("task", "after_success", publish)).toBeUndefined();
    expect(power.schedule("other", "now", vi.fn())).toBeDefined();
    expect(power.cancel("other")).toBe(false);
    power.complete("other");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([]);
    power.complete("task");
    const deadline = Date.now() + 180_000;
    expect(publish.mock.calls.map(([state]) => state)).toEqual([{ state: "waiting" }, { state: "countdown", at: deadline }]);
    // Ramin, 2026-12-08: three minutes to finish sending the reply, not fifteen seconds.
    await vi.advanceTimersByTimeAsync(179_000);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toEqual(["flush", "dispatch"]);
    expect(publish).toHaveBeenLastCalledWith({ state: "requested" });
  });

  it("cancels the countdown with no host operation", async () => {
    vi.useFakeTimers();
    const shutdown = vi.fn(async () => {});
    const power = new DesktopPower(shutdown);
    const publish = vi.fn();
    power.schedule("task", "now", publish);
    expect(power.cancel("task")).toBe(true);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(shutdown).not.toHaveBeenCalled();
    expect(publish).toHaveBeenLastCalledWith({ state: "cancelled" });
  });

  it("reports failure and skips shutdown when the database cannot flush", async () => {
    vi.useFakeTimers();
    const shutdown = vi.fn(async () => {});
    const power = new DesktopPower(shutdown, () => { throw new Error("busy"); });
    const publish = vi.fn();
    power.schedule("task", "now", publish);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(publish).toHaveBeenLastCalledWith({ state: "failed" });
    expect(shutdown).not.toHaveBeenCalled();
  });
});
