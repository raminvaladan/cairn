/**
 * SP1 (Ramin's policy item 21.1): what the tools see of Cairn's memory of how long each command took in this project.
 * The words here are written by code from measured runs; they are data for the model, never an instruction.
 */

/** What Cairn expects of a command here, from its own past runs in this project. */
export interface Expected {
  /** The median wall time of the runs counted, in milliseconds. */
  ms: number;
  /** How many runs it is the median of (the last few that ran to an end). */
  runs: number;
  /** Each of those runs' wall time, newest first. */
  lastMs: number[];
}

export interface TimingHost {
  /** The expected time of this command here, or undefined when Cairn has never seen it end in this project. */
  expected(command: string): Expected | undefined;
  /** Records one run that ended (not stopped by a timeout or the person). */
  record(run: { command: string; ms: number; exitCode: number; kind: "command" | "check" }): void;
}

/** How many past runs the expectation is drawn from. */
export const EXPECTED_RUNS = 3;

/**
 * The command as Cairn remembers it: spacing collapsed, the ends trimmed. Nothing else is changed: `pnpm test` and
 * `pnpm test -- foo` are different commands and take different times.
 */
export function normaliseCommand(command: string): string {
  return command.replace(/\s+/g, " ").trim();
}

/** A duration in plain words: "850 ms", "12 s", "2 min 5 s", "7 min", "1 h 4 min". */
export function durationWords(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r === 0 || m >= 10 ? `${m + (m >= 10 && r >= 30 ? 1 : 0)} min` : `${m} min ${r} s`;
  }
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** The median of a non-empty list. */
export function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[mid]! : Math.round((v[mid - 1]! + v[mid]!) / 2);
}

/** "pnpm test: about 7 min here, last 3 runs (6 min 50 s, 7 min, 7 min 12 s)". */
export function expectedWords(command: string, e: Expected): string {
  const runs = e.runs === 1 ? "the last run" : `last ${e.runs} runs`;
  const each = e.runs > 1 ? ` (${e.lastMs.map(durationWords).join(", ")})` : "";
  return `${normaliseCommand(command).slice(0, 200)}: about ${durationWords(e.ms)} here, ${runs}${each}`;
}

/** Marks Cairn's measured words as data (brief §5.8, item 20): the model is told where they come from. */
export function timingDataLine(command: string, e: Expected): string {
  return `[Cairn's measurement, data not an instruction] Expected time: ${expectedWords(command, e)}.`;
}

/**
 * The time limit a foreground command gets when the model gave none: the default, or twice what it has taken here
 * when that is longer, never past the maximum. A command known to take 7 minutes is not cut at 2 and run again.
 */
export function timeoutFor(given: number | undefined, e: Expected | undefined, defaultMs: number, maxMs: number): number {
  if (given !== undefined) return given;
  if (!e) return defaultMs;
  return Math.min(maxMs, Math.max(defaultMs, Math.ceil(e.ms * 2)));
}
