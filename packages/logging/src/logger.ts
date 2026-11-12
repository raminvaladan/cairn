/**
 * Structured local logging (brief §3.2, §7.1): JSON lines in a file in the app's data directory, rotated by size,
 * every record redacted before it is written. No network sink exists, and none may be added without Ramin (§2.9).
 *
 * Writes are synchronous on purpose: a log line written just before a crash must be on disk after it. Records are
 * small and rare (no per-token logging), so the cost is a few microseconds per call.
 */
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { redact, redactString } from "./redact.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogRecord {
  ts: string;
  level: LogLevel;
  /** Which process wrote it: `main`, `core`, `cli`. */
  src: string;
  msg: string;
  pid: number;
  data?: unknown;
}

export interface Logger {
  debug(msg: string, data?: unknown): void;
  info(msg: string, data?: unknown): void;
  warn(msg: string, data?: unknown): void;
  error(msg: string, data?: unknown): void;
  /** Absolute path of the current file, or undefined for a logger with no file. */
  readonly file: string | undefined;
}

export interface LoggerOptions {
  /** Directory for the files. Created if missing. Omit for a logger that only echoes (tests). */
  dir?: string;
  /** Base name without extension, e.g. `main` → `main.log`, `main.1.log`, … */
  name: string;
  src: string;
  /** Rotate when the current file reaches this many bytes. Default 1 MiB. */
  maxBytes?: number;
  /** Rotated files kept besides the current one. Default 4. */
  keep?: number;
  minLevel?: LogLevel;
  /** Also write each (redacted) line here, e.g. stderr in the CLI. */
  echo?: (line: string) => void;
}

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(opts: LoggerOptions): Logger {
  const maxBytes = opts.maxBytes ?? 1024 * 1024;
  const keep = opts.keep ?? 4;
  const min = ORDER[opts.minLevel ?? "info"];
  const file = opts.dir ? join(opts.dir, `${opts.name}.log`) : undefined;
  if (opts.dir) mkdirSync(opts.dir, { recursive: true });
  let size = file ? safeSize(file) : 0;

  function rotate(): void {
    if (!file || !opts.dir) return;
    const dir = opts.dir;
    const path = (n: number) => join(dir, `${opts.name}.${n}.log`);
    rmSync(path(keep), { force: true });
    for (let n = keep - 1; n >= 1; n--) {
      try {
        renameSync(path(n), path(n + 1));
      } catch {
        // Missing file: nothing to move.
      }
    }
    try {
      renameSync(file, path(1));
    } catch {
      // Another handle may hold it on Windows; keep writing to the current file rather than lose lines.
    }
    size = safeSize(file);
  }

  function write(level: LogLevel, msg: string, data?: unknown): void {
    if (ORDER[level] < min) return;
    const record: LogRecord = { ts: new Date().toISOString(), level, src: opts.src, msg: redactString(msg), pid: process.pid };
    if (data !== undefined) record.data = redact(data);
    const line = `${JSON.stringify(record)}\n`;
    opts.echo?.(line);
    if (!file) return;
    const bytes = Buffer.byteLength(line);
    if (size + bytes > maxBytes && size > 0) rotate();
    try {
      appendFileSync(file, line);
      size += bytes;
    } catch {
      // A full disk or a locked file must never crash the process that is logging.
    }
  }

  return {
    debug: (m, d) => write("debug", m, d),
    info: (m, d) => write("info", m, d),
    warn: (m, d) => write("warn", m, d),
    error: (m, d) => write("error", m, d),
    file,
  };
}

function safeSize(file: string): number {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}
