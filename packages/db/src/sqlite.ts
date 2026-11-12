/**
 * The SQLite wrapper (brief §3.5, §3.6). Driver: the runtime's built-in `node:sqlite` (D-P3-01), chosen over
 * `better-sqlite3` because it needs no native build, adds nothing to the installer, and was proven stable with WAL
 * in the packaged app in P1. One file per app data directory; WAL journaling with `synchronous=FULL` so a process
 * kill or a power cut never leaves a corrupt database or a torn event (brief §3.4, §7.5).
 *
 * Journaling is WAL with `synchronous=NORMAL` by default (D-P3-02): SQLite's recommended WAL setting, which never
 * corrupts and never writes a torn event on a crash or a power cut — it can only lose the last in-flight transaction
 * on a hard power loss, which the resumable event log tolerates, and which is ~15× faster than FULL for the
 * one-event-per-transaction writes the store makes (measured, docs/STACK.md). `synchronous: "full"` opts into an
 * fsync on every commit for callers that want that last transaction durable too.
 *
 * This is a thin, synchronous handle. The core runs it on a worker so a long query never blocks the agent loop
 * (that wiring is P5); here it is a plain object other `@cairn/db` modules build on.
 */
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementSync } from "node:sqlite";

export type { SQLInputValue, SQLOutputValue, StatementSync };

/** A prepared row as `node:sqlite` returns it. */
export type Row = Record<string, SQLOutputValue>;

export interface OpenOptions {
  /** `normal` (default) is WAL's crash- and torn-write-safe setting; `full` additionally fsyncs on every commit. */
  synchronous?: "full" | "normal";
  /** Open the file read-only (for an export or a check that must not write). */
  readOnly?: boolean;
  /** How long a writer waits for a lock before failing, in milliseconds. */
  busyTimeoutMs?: number;
}

/**
 * An open SQLite database. Prefer {@link CairnDatabase.transaction} for any multi-statement write so a crash leaves
 * all of it or none of it (brief §3.4).
 */
export class CairnDatabase {
  readonly #db: DatabaseSync;
  #inTransaction = false;

  constructor(
    readonly path: string,
    options: OpenOptions = {},
  ) {
    const { synchronous = "normal", readOnly = false, busyTimeoutMs = 5000 } = options;
    this.#db = new DatabaseSync(path, { readOnly, enableForeignKeyConstraints: true });
    if (!readOnly) {
      // WAL lets a reader and a writer coexist and is the mode P1 proved; NORMAL is WAL's crash-safe synchronous level.
      this.#db.exec("PRAGMA journal_mode = WAL;");
      this.#db.exec(`PRAGMA synchronous = ${synchronous === "full" ? "FULL" : "NORMAL"};`);
    }
    this.#db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))};`);
    this.#db.exec("PRAGMA foreign_keys = ON;");
  }

  /** Run raw SQL with no parameters and no result (DDL, PRAGMA). */
  exec(sql: string): void {
    this.#db.exec(sql);
  }

  /** Prepare a statement for repeated use. */
  prepare(sql: string): StatementSync {
    return this.#db.prepare(sql);
  }

  /** Run a parameterised statement that returns nothing meaningful; returns rows changed. */
  run(sql: string, ...params: SQLInputValue[]): number {
    const changes = this.#db.prepare(sql).run(...params).changes;
    return typeof changes === "bigint" ? Number(changes) : changes;
  }

  /** First row of a query, or `undefined`. */
  get<T extends Row = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.#db.prepare(sql).get(...params) as T | undefined;
  }

  /** Every row of a query. */
  all<T extends Row = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.#db.prepare(sql).all(...params) as T[];
  }

  /**
   * Run `fn` inside one immediate transaction. Commits if it returns, rolls back if it throws. Not re-entrant: a
   * nested call throws, so a caller never silently loses the atomicity it asked for.
   */
  transaction<T>(fn: () => T): T {
    if (this.#inTransaction) throw new Error("CairnDatabase.transaction is not re-entrant");
    this.#inTransaction = true;
    this.#db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.#db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.#db.exec("ROLLBACK;");
      } catch {
        // A failed rollback (e.g. the connection is gone) must not mask the original error.
      }
      throw error;
    } finally {
      this.#inTransaction = false;
    }
  }

  /** `PRAGMA integrity_check`: `ok`, or the first problems it reports. */
  integrityCheck(): string {
    const row = this.#db.prepare("PRAGMA integrity_check;").get() as { integrity_check?: string } | undefined;
    return row?.integrity_check ?? "unknown";
  }

  /** The schema version pointer (`PRAGMA user_version`), the migration runner's cursor. */
  get userVersion(): number {
    const row = this.#db.prepare("PRAGMA user_version;").get() as { user_version?: number } | undefined;
    return row?.user_version ?? 0;
  }
  set userVersion(version: number) {
    // PRAGMA user_version does not take a bound parameter; the value is a validated integer.
    this.#db.exec(`PRAGMA user_version = ${Math.trunc(version)};`);
  }

  close(): void {
    this.#db.close();
  }
}

/** Open (creating if needed) a Cairn database at `path`. */
export function openDatabase(path: string, options?: OpenOptions): CairnDatabase {
  return new CairnDatabase(path, options);
}
