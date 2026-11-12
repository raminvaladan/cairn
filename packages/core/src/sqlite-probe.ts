/**
 * The P1 probe of docs/STACK.md §SQLite: does the runtime's built-in `node:sqlite` open a file, run a WAL-mode
 * transaction, and does it warn or need a flag? Not the data layer (that is P3); this only reports what happened.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { SqliteProbeResult } from "@cairn/protocol";

interface StatementLike {
  run(...args: unknown[]): unknown;
  get(...args: unknown[]): unknown;
}
interface DatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): StatementLike;
  close(): void;
}
interface SqliteModule {
  DatabaseSync: new (path: string) => DatabaseLike;
}

export async function probeSqlite(dir: string): Promise<SqliteProbeResult> {
  const warnings: string[] = [];
  const onWarning = (w: Error) => warnings.push(`${w.name}: ${w.message}`.slice(0, 500));
  process.on("warning", onWarning);
  const base: Pick<SqliteProbeResult, "nodeVersion" | "warnings"> = { nodeVersion: process.versions.node, warnings };
  const file = join(dir, `sqlite-probe-${process.pid}.sqlite`);
  try {
    mkdirSync(dir, { recursive: true });
    // getBuiltinModule loads it at run time, so a runtime without it reports an error instead of failing to start.
    const sqlite = process.getBuiltinModule("node:sqlite") as SqliteModule | undefined;
    if (!sqlite) return { ...base, ok: false, error: "node:sqlite is not available in this runtime" };
    const db = new sqlite.DatabaseSync(file);
    const journal = db.prepare("PRAGMA journal_mode = WAL").get() as { journal_mode?: string } | undefined;
    db.exec("PRAGMA synchronous = FULL; CREATE TABLE probe (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    const insert = db.prepare("INSERT INTO probe (body) VALUES (?)");
    db.exec("BEGIN");
    for (let i = 0; i < 100; i++) insert.run(`row ${i}`);
    db.exec("COMMIT");
    const count = db.prepare("SELECT count(*) AS n FROM probe").get() as { n: number };
    const version = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
    db.close();
    // Warnings are emitted on the next tick; let them arrive before reporting.
    await new Promise((r) => setTimeout(r, 50));
    return {
      ...base,
      ok: true,
      sqliteVersion: version.v,
      ...(journal?.journal_mode ? { journalMode: journal.journal_mode } : {}),
      rows: Number(count.n),
    };
  } catch (error) {
    return { ...base, ok: false, error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) };
  } finally {
    process.off("warning", onWarning);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
  }
}
