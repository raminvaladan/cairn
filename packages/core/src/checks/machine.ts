/**
 * SP1 (Ramin's policy item 21.4): before a heavy or timing-sensitive run Cairn reads the machine's state (mains power,
 * free memory, CPU load) and says so on the row and on the proof card when timings cannot be trusted. It never skips
 * a check for it.
 *
 * Mains is read the way this repository's own timing runs read it (tests/e2e/repeat.mjs, S1): Win32_Battery's
 * BatteryStatus 2, or no battery at all, is mains; any other status is not (D-SP1-04). CPU load is sampled from
 * os.cpus() over a short window (no extra process); free memory from os.freemem(). Read at most once per
 * {@link MACHINE_CACHE_MS}, so a round of checks costs one reading.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, freemem, totalmem } from "node:os";
import { join } from "node:path";

export interface MachineState {
  /** false: on mains (or no battery); true: not on mains; null: could not be read (said as unknown, never as mains). */
  onBattery: boolean | null;
  batteryStatus: number | null;
  freeMemMiB: number;
  totalMemMiB: number;
  /** The whole machine's CPU use over the sample window, in percent. */
  cpuPercent: number;
  at: string;
}

/** CPU use at or above this is a busy machine (D-SP1-04). */
export const BUSY_CPU_PERCENT = 85;
/** Free memory under this share of the total, or under {@link LOW_MEM_MIB}, is a busy machine too. */
export const LOW_MEM_SHARE = 0.1;
export const LOW_MEM_MIB = 1024;
export const MACHINE_CACHE_MS = 30_000;
const SAMPLE_MS = 500;

/** Win32_Battery.BatteryStatus, or null when there is no battery (or not Windows). Undefined: it could not be read. */
export function readBatteryStatus(timeoutMs = 8_000): Promise<number | null | undefined> {
  if (process.platform !== "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    // By its full path: powershell.exe is not on every PATH Cairn may be started with (Git Bash's, for one).
    const child = spawn(join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_Battery | Select-Object -First 1).BatteryStatus"], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (b: Buffer) => (out += b.toString("utf8")));
    const timer = setTimeout(() => {
      child.kill();
      resolve(undefined);
    }, timeoutMs);
    child.once("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(undefined);
      const t = out.trim();
      if (t === "") return resolve(null);
      const n = Number(t);
      resolve(Number.isFinite(n) ? n : undefined);
    });
  });
}

function cpuTimes(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const c of cpus()) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
  }
  return { idle, total };
}

export function sampleCpuPercent(ms = SAMPLE_MS): Promise<number> {
  const a = cpuTimes();
  return new Promise((resolve) =>
    setTimeout(() => {
      const b = cpuTimes();
      const total = b.total - a.total;
      resolve(total <= 0 ? 0 : Math.round(100 * (1 - (b.idle - a.idle) / total)));
    }, ms),
  );
}

export interface MachineReaders {
  battery?: () => Promise<number | null | undefined>;
  cpu?: () => Promise<number>;
  mem?: () => { free: number; total: number };
  now?: () => string;
}

export async function readMachine(r: MachineReaders = {}): Promise<MachineState> {
  const [status, cpu] = await Promise.all([(r.battery ?? readBatteryStatus)(), (r.cpu ?? sampleCpuPercent)()]);
  const mem = r.mem?.() ?? { free: freemem(), total: totalmem() };
  return {
    onBattery: status === undefined ? null : status === null ? false : status !== 2,
    batteryStatus: status ?? null,
    freeMemMiB: Math.round(mem.free / 1048576),
    totalMemMiB: Math.round(mem.total / 1048576),
    cpuPercent: cpu,
    at: r.now?.() ?? new Date().toISOString(),
  };
}

/**
 * Why timings measured now cannot be trusted, in plain words, or undefined when the machine is on mains and not busy:
 * "Running on battery", "the machine is busy (CPU 92 %)", "little free memory (600 MiB of 16,000)" (Ramin, SP2: plain
 * words, no status numbers). A machine with no battery is never "on battery". Since SP2 this is shown only on a check
 * the person marked timing-sensitive; for every other check it only keeps the time out of the command-time memory.
 */
export function machineWarning(m: MachineState): string | undefined {
  const parts: string[] = [];
  if (m.onBattery === true) parts.push("running on battery");
  if (m.onBattery === null) parts.push("the power source could not be read");
  if (m.cpuPercent >= BUSY_CPU_PERCENT) parts.push(`the machine is busy (CPU ${m.cpuPercent} %)`);
  if (m.freeMemMiB < LOW_MEM_MIB || m.freeMemMiB < m.totalMemMiB * LOW_MEM_SHARE) parts.push(`little free memory (${m.freeMemMiB.toLocaleString("en")} MiB of ${m.totalMemMiB.toLocaleString("en")})`);
  if (parts.length === 0) return undefined;
  const text = `${parts.join(", ")}: timings are not trustworthy.`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** One reading per {@link MACHINE_CACHE_MS}: a round of checks costs one. */
export class MachineGuard {
  readonly #r: MachineReaders;
  #last: { at: number; state: Promise<MachineState> } | undefined;
  readonly #cacheMs: number;
  constructor(r: MachineReaders = {}, cacheMs = MACHINE_CACHE_MS) {
    this.#r = r;
    this.#cacheMs = cacheMs;
  }
  read(): Promise<MachineState> {
    const now = Date.now();
    if (!this.#last || now - this.#last.at > this.#cacheMs) this.#last = { at: now, state: readMachine(this.#r) };
    return this.#last.state;
  }
}

/**
 * The end-to-end tests' stand-in for the battery (D-SP1-06): with `CAIRN_E2E_BATTERY_FILE` set, the status is read from
 * that file at every reading (a number, or empty for no battery) and nothing is cached, so a spec can show the warning.
 * It changes only what the guard reports; nothing is skipped or allowed by it.
 */
export function machineGuardFor(env: NodeJS.ProcessEnv = process.env): MachineGuard {
  const file = env["CAIRN_E2E_BATTERY_FILE"];
  if (!file) return new MachineGuard();
  return new MachineGuard(
    {
      battery: () => {
        try {
          const t = readFileSync(file, "utf8").trim();
          return Promise.resolve(t === "" ? null : Number.isFinite(Number(t)) ? Number(t) : undefined);
        } catch {
          return Promise.resolve(undefined);
        }
      },
    },
    0,
  );
}
