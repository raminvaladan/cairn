/**
 * The migration runner (brief §3.5). `PRAGMA user_version` is the cursor; `_migrations` is the audit log. Each
 * migration runs inside one transaction with the version bump, so a crash mid-migration leaves the database at a
 * clean earlier version, never half-migrated. Applying the remaining migrations from any earlier version produces
 * the same schema as applying them all from an empty file (the P3 proof).
 */
import { MIGRATIONS, type Migration } from "./migrations.js";
import type { CairnDatabase } from "./sqlite.js";

export { MIGRATIONS, type Migration };

export interface MigrateResult {
  /** Schema version before this run. */
  from: number;
  /** Schema version after this run. */
  to: number;
  /** Versions applied, in order. */
  applied: number[];
}

/** The highest version any migration defines — the current schema version. */
export function latestVersion(migrations: readonly Migration[] = MIGRATIONS): number {
  return migrations.reduce((max, m) => Math.max(max, m.version), 0);
}

function ensureMetaTable(db: CairnDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      version     INTEGER PRIMARY KEY,
      name        TEXT NOT NULL,
      applied_at  TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS _migrations_no_update BEFORE UPDATE ON _migrations BEGIN
      SELECT RAISE(ABORT, '_migrations is append-only: UPDATE is refused');
    END;
    CREATE TRIGGER IF NOT EXISTS _migrations_no_delete BEFORE DELETE ON _migrations BEGIN
      SELECT RAISE(ABORT, '_migrations is append-only: DELETE is refused');
    END;
  `);
}

/** Thrown when a database's schema version is above the latest migration this build knows (brief §7.5 safety). */
export class DatabaseTooNewError extends Error {
  constructor(
    readonly fileVersion: number,
    readonly latest: number,
  ) {
    super(
      `This database is at schema version ${fileVersion}, newer than this app knows (latest ${latest}). ` +
        `Refusing to open it so an older app cannot corrupt a newer file; update the app.`,
    );
    this.name = "DatabaseTooNewError";
  }
}

/**
 * Bring `db` up to `options.to` (the latest version by default), applying only migrations newer than the database's
 * current `user_version`. Migrations must be contiguous from 1 and strictly increasing.
 */
export function migrate(
  db: CairnDatabase,
  options: { to?: number; migrations?: readonly Migration[]; now?: () => string } = {},
): MigrateResult {
  const migrations = [...(options.migrations ?? MIGRATIONS)].sort((a, b) => a.version - b.version);
  assertContiguous(migrations);
  const now = options.now ?? (() => new Date().toISOString());
  const latest = latestVersion(migrations);
  const target = options.to ?? latest;

  // Refuse a file written by a newer app before touching it, so an older build never half-migrates a future schema.
  const from = db.userVersion;
  if (from > latest) throw new DatabaseTooNewError(from, latest);

  ensureMetaTable(db);
  const applied: number[] = [];

  for (const migration of migrations) {
    if (migration.version <= from) continue;
    if (migration.version > target) break;
    db.transaction(() => {
      migration.up(db);
      db.prepare("INSERT INTO _migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        migration.version,
        migration.name,
        now(),
      );
      db.userVersion = migration.version;
    });
    applied.push(migration.version);
  }

  return { from, to: db.userVersion, applied };
}

function assertContiguous(migrations: readonly Migration[]): void {
  for (let i = 0; i < migrations.length; i++) {
    const expected = i + 1;
    const actual = migrations[i]?.version;
    if (actual !== expected) {
      throw new Error(`Migrations must be contiguous from 1; expected version ${expected}, found ${actual}`);
    }
  }
}
