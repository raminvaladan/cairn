/**
 * SP1 item 21.4: the machine guard's reading and words (injected readers), one real reading of this laptop, and the
 * cache that makes a round of checks cost one reading.
 */
import { describe, expect, it } from "vitest";
import { MachineGuard, machineWarning, readBatteryStatus, readMachine } from "./machine.js";

const GiB = 1024 * 1048576;
const state = (battery: number | null | undefined, cpu: number, freeGiB = 8, totalGiB = 16) => readMachine({ battery: () => Promise.resolve(battery), cpu: () => Promise.resolve(cpu), mem: () => ({ free: freeGiB * GiB, total: totalGiB * GiB }), now: () => "2026-11-18T15:00:00.000Z" });

describe("the machine guard", () => {
  it("reads mains as this repository's timing runs do: status 2 or no battery; anything else is not mains; unread is unknown", async () => {
    expect((await state(2, 10)).onBattery).toBe(false);
    expect((await state(null, 10)).onBattery).toBe(false);
    expect((await state(1, 10)).onBattery).toBe(true);
    expect((await state(6, 10)).onBattery).toBe(true);
    expect((await state(undefined, 10)).onBattery).toBeNull();
  });

  it("says why timings cannot be trusted, and nothing on a quiet machine on mains", async () => {
    expect(machineWarning(await state(2, 20))).toBeUndefined();
    // SP2, Ramin's decision: plain words ("running on battery"), no status numbers.
    expect(machineWarning(await state(1, 20))).toBe("Running on battery: timings are not trustworthy.");
    expect(machineWarning(await state(2, 92))).toBe("The machine is busy (CPU 92 %): timings are not trustworthy.");
    expect(machineWarning(await state(2, 10, 0.5, 16))).toBe("Little free memory (512 MiB of 16,384): timings are not trustworthy.");
    expect(machineWarning(await state(undefined, 10))).toBe("The power source could not be read: timings are not trustworthy.");
    expect(machineWarning(await state(1, 92))).toBe("Running on battery, the machine is busy (CPU 92 %): timings are not trustworthy.");
    // A machine with no battery is never "on battery".
    expect(machineWarning(await state(null, 10))).toBeUndefined();
  });

  it("reads this laptop for real: a battery status or none, a CPU percentage, the memory", async () => {
    const status = await readBatteryStatus();
    expect(status === null || (typeof status === "number" && status >= 1 && status <= 11)).toBe(true);
    const m = await readMachine();
    expect(m.cpuPercent).toBeGreaterThanOrEqual(0);
    expect(m.cpuPercent).toBeLessThanOrEqual(100);
    expect(m.totalMemMiB).toBeGreaterThan(m.freeMemMiB);
    console.log(`SP1 machine reading here: battery status ${status ?? "none"}, CPU ${m.cpuPercent} %, ${m.freeMemMiB} of ${m.totalMemMiB} MiB free`);
  }, 30_000);

  it("reads once per 30 s however many checks ask", async () => {
    let reads = 0;
    const g = new MachineGuard({ battery: () => (reads++, Promise.resolve(2)), cpu: () => Promise.resolve(5), mem: () => ({ free: 8 * GiB, total: 16 * GiB }) });
    await Promise.all([g.read(), g.read(), g.read()]);
    await g.read();
    expect(reads).toBe(1);
  });
});
