/**
 * `@cairn/db` — SQLite data layer (brief §3.5). Numbered migrations, the append-only event store, repositories, the
 * secure-storage service, settings, JSONL export and the content-addressed backup store. Node only, no Electron, no
 * network. Driver: the runtime's built-in `node:sqlite` (D-P3-01).
 */
export { CairnDatabase, openDatabase, type OpenOptions, type Row, type StatementSync } from "./sqlite.js";
export { migrate, latestVersion, MIGRATIONS, DatabaseTooNewError, type Migration, type MigrateResult } from "./migrate.js";
export { EventStore, type ReadRange, type IntegrityReport, rowToEvent } from "./event-store.js";
export { ContinuityStore, type ContinuityRevisionInput } from "./continuity.js";
export { ClassificationQueue, type Classifier } from "./classification.js";
export { ContinuityWorkStore, type WorkCommand } from "./continuity-work.js";
export { rebuildContinuity } from "./continuity-rebuild.js";
export {
  createRepositories,
  type Repositories,
  type Environment,
  type EnvironmentFolder,
  type EnvironmentVariable,
  type WorktreeRow,
  type Session,
  type ProviderAccount,
  type Model,
  type UsageRecord,
  type UsageTotals,
  type PermissionRule,
  type LessonApplied,
  type Rating,
  type Check,
  type TaskListSnapshot,
  type BackupRecord,
  type ToolCall,
} from "./repositories.js";
export { SettingsService } from "./settings.js";
export {
  SecretStore,
  createAesGcmEncryptor,
  createKeyfileEncryptor,
  loadOrCreateKey,
  type Encryptor,
  type KeyIo,
} from "./secrets.js";
export { BackupStore, CorruptBackupError, type PutResult, type BackupFs } from "./backups.js";
export {
  exportSessionEventsJsonl,
  importSessionEventsJsonl,
  exportSessionChatJsonl,
  type ImportResult,
  type ChatLine,
} from "./export.js";
export { assertNoSecret, looksLikeSecret, SecretInColumnError } from "./guard.js";
export { ulid, createUlid, isUlid, type Random } from "./ulid.js";
export { canonicalJson, sha256Hex, eventChecksum, type ChecksumInput } from "./checksum.js";

/**
 * Open a Cairn database at `path` and migrate it to the latest schema. The one call a host (core, CLI) makes to get a
 * ready database. Returns the handle plus a fresh {@link EventStore} and {@link Repositories} over it.
 */
import { EventStore } from "./event-store.js";
import { migrate } from "./migrate.js";
import { createRepositories, type Repositories } from "./repositories.js";
import { openDatabase, type CairnDatabase, type OpenOptions } from "./sqlite.js";

export interface OpenedDatabase {
  db: CairnDatabase;
  events: EventStore;
  repos: Repositories;
}

export function openAndMigrate(path: string, options?: OpenOptions): OpenedDatabase {
  const db = openDatabase(path, options);
  migrate(db);
  return { db, events: new EventStore(db), repos: createRepositories(db) };
}
