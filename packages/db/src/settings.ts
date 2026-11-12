/**
 * The settings service (brief §3.5). Small key/JSON-value store over the `settings` table. Values are whatever a
 * phase needs (a theme choice, a window size, a detected-checks confirmation); no secret goes here — those go to the
 * secure-storage service.
 */
import { assertNoSecret } from "./guard.js";
import type { CairnDatabase, Row } from "./sqlite.js";

export class SettingsService {
  readonly #db: CairnDatabase;
  readonly #now: () => string;

  constructor(db: CairnDatabase, options: { now?: () => string } = {}) {
    this.#db = db;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  /** The value under `key`, parsed from JSON, or `undefined`. */
  get<T = unknown>(key: string): T | undefined {
    const row = this.#db.get<Row>("SELECT value FROM settings WHERE key = ?", key);
    return row === undefined ? undefined : (JSON.parse(row["value"] as string) as T);
  }

  /** The value under `key`, or `fallback` if it is unset. */
  getOr<T>(key: string, fallback: T): T {
    const value = this.get<T>(key);
    return value === undefined ? fallback : value;
  }

  /** Set `key` to `value` (serialised as JSON), replacing any existing value. Secrets belong in the secure store. */
  set(key: string, value: unknown): void {
    const serialised = JSON.stringify(value);
    // A setting is never the place for a key (brief §5.8); refuse a secret-shaped value, as the domain tables do.
    assertNoSecret("settings", serialised);
    const now = this.#now();
    this.#db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key,
      serialised,
      now,
    );
  }

  has(key: string): boolean {
    return this.#db.get("SELECT 1 AS one FROM settings WHERE key = ?", key) !== undefined;
  }

  delete(key: string): void {
    this.#db.run("DELETE FROM settings WHERE key = ?", key);
  }

  /** Every setting as a plain object. */
  all(): Record<string, unknown> {
    const rows = this.#db.all<Row>("SELECT key, value FROM settings ORDER BY key ASC");
    const out: Record<string, unknown> = {};
    for (const row of rows) out[row["key"] as string] = JSON.parse(row["value"] as string);
    return out;
  }
}
