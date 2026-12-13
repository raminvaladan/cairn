/**
 * Numbered migrations (brief §3.5). Every table is created by a migration; the runner ({@link ./migrate}) applies
 * them in order and records each. Migration 1 creates every table of §3.5 (plus `secrets`, the only place a key's
 * ciphertext is kept); later migrations are additive. Never edit a shipped migration — add the next number.
 */
import type { CairnDatabase } from "./sqlite.js";

export interface Migration {
  readonly version: number;
  readonly name: string;
  up(db: CairnDatabase): void;
}

/** Migration 1: every table of brief §3.5, from an empty file. */
const initial: Migration = {
  version: 1,
  name: "initial schema",
  up(db) {
    db.exec(`
      CREATE TABLE environments (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        runs_in     TEXT NOT NULL DEFAULT 'local',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );

      CREATE TABLE environment_folders (
        id              TEXT PRIMARY KEY,
        environment_id  TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        path            TEXT NOT NULL,
        worktree        INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_environment_folders_env ON environment_folders(environment_id);

      CREATE TABLE sessions (
        id                 TEXT PRIMARY KEY,
        environment_id     TEXT REFERENCES environments(id) ON DELETE SET NULL,
        parent_session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        title              TEXT NOT NULL,
        brief              TEXT,
        result             TEXT,
        mode               TEXT NOT NULL,
        model_id           TEXT NOT NULL,
        created_at         TEXT NOT NULL,
        updated_at         TEXT NOT NULL
      );
      CREATE INDEX idx_sessions_parent ON sessions(parent_session_id);

      CREATE TABLE events (
        id          TEXT PRIMARY KEY,
        session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq         INTEGER NOT NULL,
        type        TEXT NOT NULL,
        v           INTEGER NOT NULL,
        ts          TEXT NOT NULL,
        turn_id     TEXT,
        step_id     TEXT,
        parent_id   TEXT,
        payload     TEXT NOT NULL,
        checksum    TEXT NOT NULL,
        UNIQUE(session_id, seq)
      );
      CREATE INDEX idx_events_session_seq ON events(session_id, seq);

      CREATE TABLE tool_calls (
        id             TEXT PRIMARY KEY,
        session_id     TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        call_id        TEXT NOT NULL,
        tool           TEXT NOT NULL,
        status         TEXT NOT NULL,
        model_id       TEXT,
        requested_seq  INTEGER,
        result_seq     INTEGER,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        UNIQUE(session_id, call_id)
      );

      CREATE TABLE backups (
        id          TEXT PRIMARY KEY,
        session_id  TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        path        TEXT NOT NULL,
        hash        TEXT NOT NULL,
        bytes       INTEGER NOT NULL,
        existed     INTEGER NOT NULL,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_backups_hash ON backups(hash);

      CREATE TABLE checks (
        id           TEXT PRIMARY KEY,
        session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        kind         TEXT NOT NULL,
        command      TEXT NOT NULL,
        ok           INTEGER,
        exit_code    INTEGER,
        passed       INTEGER,
        failed       INTEGER,
        skipped      INTEGER,
        duration_ms  INTEGER,
        output_ref   TEXT,
        created_at   TEXT NOT NULL
      );
      CREATE INDEX idx_checks_session ON checks(session_id);

      CREATE TABLE proofs (
        id          TEXT PRIMARY KEY,
        session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        card        TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );

      CREATE TABLE task_lists (
        id              TEXT PRIMARY KEY,
        session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        items           TEXT NOT NULL,
        in_progress_id  TEXT,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_task_lists_session ON task_lists(session_id);

      CREATE TABLE provider_accounts (
        id          TEXT PRIMARY KEY,
        provider    TEXT NOT NULL,
        label       TEXT NOT NULL,
        base_url    TEXT,
        secret_ref  TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );

      CREATE TABLE models (
        id                   TEXT PRIMARY KEY,
        provider_account_id  TEXT NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
        model_key            TEXT NOT NULL,
        display_name         TEXT NOT NULL,
        passport             TEXT NOT NULL,
        created_at           TEXT NOT NULL,
        updated_at           TEXT NOT NULL,
        UNIQUE(provider_account_id, model_key)
      );

      CREATE TABLE usage (
        id             TEXT PRIMARY KEY,
        session_id     TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        request_id     TEXT NOT NULL,
        model_id       TEXT NOT NULL,
        tokens_in      INTEGER NOT NULL,
        tokens_out     INTEGER NOT NULL,
        tokens_cached  INTEGER NOT NULL,
        cost           REAL NOT NULL,
        currency       TEXT NOT NULL,
        estimated      INTEGER NOT NULL,
        created_at     TEXT NOT NULL
      );
      CREATE INDEX idx_usage_session ON usage(session_id);
      CREATE INDEX idx_usage_model ON usage(model_id);

      CREATE TABLE lessons_applied (
        id             TEXT PRIMARY KEY,
        session_id     TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        lesson_number  TEXT NOT NULL,
        step_id        TEXT,
        trigger        TEXT NOT NULL,
        helped         INTEGER,
        created_at     TEXT NOT NULL
      );
      CREATE INDEX idx_lessons_applied_session ON lessons_applied(session_id);

      CREATE TABLE ratings (
        id           TEXT PRIMARY KEY,
        session_id   TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        target_type  TEXT NOT NULL,
        target_id    TEXT NOT NULL,
        rating       INTEGER NOT NULL,
        note         TEXT,
        created_at   TEXT NOT NULL
      );

      CREATE TABLE permission_rules (
        id              TEXT PRIMARY KEY,
        environment_id  TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        tool            TEXT NOT NULL,
        pattern         TEXT NOT NULL,
        decision        TEXT NOT NULL,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_permission_rules_env ON permission_rules(environment_id);

      CREATE TABLE settings (
        key         TEXT PRIMARY KEY,
        value       TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );

      CREATE TABLE secrets (
        name        TEXT PRIMARY KEY,
        ciphertext  BLOB NOT NULL,
        algo        TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
    `);
  },
};

/** Migration 2: lookup indexes that P4–P8 lean on. Additive; proves a step-by-step migration from version 1. */
const lookupIndexes: Migration = {
  version: 2,
  name: "lookup indexes",
  up(db) {
    db.exec(`
      CREATE INDEX idx_events_type ON events(type);
      CREATE INDEX idx_tool_calls_session ON tool_calls(session_id);
      CREATE INDEX idx_proofs_session ON proofs(session_id);
      CREATE INDEX idx_ratings_target ON ratings(target_type, target_id);
      CREATE INDEX idx_sessions_env ON sessions(environment_id);
    `);
  },
};

/**
 * Migration 3: make `events` append-only in the database itself (brief §3.4). Triggers raise on any UPDATE or DELETE,
 * so nothing — not a bug, not a direct SQL edit — can rewrite or remove a recorded event. Because the `sessions`→
 * `events` foreign key is `ON DELETE CASCADE`, deleting a session that has events is refused too: a session is ended
 * and archived (its `result`), never hard-deleted (D-P3-12).
 */
const appendOnlyEvents: Migration = {
  version: 3,
  name: "append-only events",
  up(db) {
    db.exec(`
      CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN
        SELECT RAISE(ABORT, 'events is append-only: UPDATE is refused');
      END;
      CREATE TRIGGER events_no_delete BEFORE DELETE ON events BEGIN
        SELECT RAISE(ABORT, 'events is append-only: DELETE is refused');
      END;
    `);
  },
};

/**
 * Migration 4 (P4): what adding a key needs. An account records its wire format (a custom provider speaks either);
 * discovered models are all stored, and `enabled` says which ones the person ticked (brief §4.3). Usage gets an index
 * by time, for "this month, by model" (brief §4.4). Additive: existing rows keep working with the defaults.
 */
const providerAccountsP4: Migration = {
  version: 4,
  name: "provider format, enabled models, usage by time",
  up(db) {
    db.exec(`
      ALTER TABLE provider_accounts ADD COLUMN format TEXT NOT NULL DEFAULT 'openai';
      ALTER TABLE models ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;
      CREATE INDEX idx_usage_created ON usage(created_at);
    `);
  },
};

/**
 * Migration 5 (P11): environments in full (brief §6.5). A variable row holds only its **name** and the name of its
 * secret (`secret_ref`): the value lives in `secrets` as ciphertext, never in a column. A worktree row is one session's
 * git worktree of one folder: where it was made from, where it is, its branch and the commit it started at. Both go
 * with their environment (`ON DELETE CASCADE`), after the app has removed the worktrees and the secrets themselves.
 */
const environmentsP11: Migration = {
  version: 5,
  name: "environment variables and worktrees",
  up(db) {
    db.exec(`
      CREATE TABLE environment_variables (
        id              TEXT PRIMARY KEY,
        environment_id  TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        name            TEXT NOT NULL,
        secret_ref      TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        UNIQUE (environment_id, name)
      );
      CREATE TABLE worktrees (
        id              TEXT PRIMARY KEY,
        environment_id  TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        session_id      TEXT NOT NULL,
        source_path     TEXT NOT NULL,
        path            TEXT NOT NULL,
        branch          TEXT NOT NULL,
        base_commit     TEXT NOT NULL,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_worktrees_env ON worktrees(environment_id);
      CREATE INDEX idx_worktrees_session ON worktrees(session_id);
    `);
  },
};

/**
 * Migration 6 (M1): the memory service's tables. A memory's words, its detail and its links live only in `body`,
 * encrypted with AES-256-GCM under the app's master key (the key secure storage protects). The three local indexes hold
 * no plaintext: `memory_terms` (by words) and `memory_links` (by file, package, command or memory) are keyed by an HMAC
 * of each normalised word or link under a key of their own (kept in `secrets`), and time and type are plain columns of
 * `memories` with their own indexes. `memory_tombstones` keeps the HMAC of every deleted memory's words, so the filing
 * step never files it again. A project's memories go with their environment (`ON DELETE CASCADE`).
 */
const memoryM1: Migration = {
  version: 6,
  name: "memory service",
  up(db) {
    db.exec(`
      CREATE TABLE memories (
        id                 TEXT PRIMARY KEY,
        layer              TEXT NOT NULL CHECK (layer IN ('person', 'project', 'history')),
        type               TEXT NOT NULL,
        origin             TEXT NOT NULL,
        state              TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'archived', 'stale')),
        project_id         TEXT REFERENCES environments(id) ON DELETE CASCADE,
        strength           REAL NOT NULL DEFAULT 1,
        body               BLOB NOT NULL,
        algo               TEXT NOT NULL,
        content_mac        INTEGER NOT NULL,
        term_count         INTEGER NOT NULL DEFAULT 0,
        source_session_id  TEXT,
        source_event_id    TEXT,
        how                TEXT NOT NULL,
        created_at         TEXT NOT NULL,
        confirmed_at       TEXT,
        used_at            TEXT,
        state_why          TEXT,
        superseded_by      TEXT,
        edited             INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_memories_place ON memories(layer, project_id, state, type);
      CREATE INDEX idx_memories_time ON memories(state, created_at);
      CREATE INDEX idx_memories_mac ON memories(content_mac);
      CREATE INDEX idx_memories_source ON memories(source_session_id);

      CREATE TABLE memory_terms (
        term       INTEGER NOT NULL,
        memory_id  TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        PRIMARY KEY (term, memory_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_memory_terms_memory ON memory_terms(memory_id);

      CREATE TABLE memory_links (
        link       INTEGER NOT NULL,
        memory_id  TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
        kind       TEXT NOT NULL,
        PRIMARY KEY (link, memory_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_memory_links_memory ON memory_links(memory_id);

      CREATE TABLE memory_tombstones (
        content_mac      INTEGER NOT NULL,
        source_event_id  TEXT,
        project_id       TEXT,
        deleted_at       TEXT NOT NULL
      );
      CREATE INDEX idx_memory_tombstones_event ON memory_tombstones(source_event_id);
      CREATE INDEX idx_memory_tombstones_mac ON memory_tombstones(content_mac);

      CREATE TABLE memory_events (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        kind        TEXT NOT NULL,
        at          TEXT NOT NULL,
        session_id  TEXT,
        detail      TEXT NOT NULL
      );
    `);
  },
};

/**
 * Migration 7 (M2, knowing the project): the project index beside M1's store, under M1's keys (D-M2-02). Every word
 * that came from the project (a path, a symbol's name and signature, a summary, the map) is in an AES-256-GCM `body`
 * under the master key; lookups go by a 48-bit HMAC under M1's index key (`name_mac`, `path_mac`), so no name is on disk
 * in plaintext. `know_uses` holds HMACs and line numbers only. Sizes, times, counts and a file's fingerprint HMAC are
 * plain columns. A lasting project note is an M1 memory of a note type; `proposed` marks one the model proposed that
 * the person has not approved yet (never used until approved). Everything goes with its environment.
 */
const knowingM2: Migration = {
  version: 7,
  name: "project index",
  up(db) {
    db.exec(`
      ALTER TABLE memories ADD COLUMN proposed INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE know_projects (
        project_id       TEXT PRIMARY KEY REFERENCES environments(id) ON DELETE CASCADE,
        structure_mac    INTEGER,
        map              BLOB,
        map_at           TEXT,
        files            INTEGER NOT NULL DEFAULT 0,
        symbols          INTEGER NOT NULL DEFAULT 0,
        indexed_at       TEXT,
        index_ms         INTEGER,
        index_how        TEXT,
        snapshot         BLOB,
        snapshot_at      TEXT
      );

      CREATE TABLE know_files (
        project_id   TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        path_mac     INTEGER NOT NULL,
        body         BLOB NOT NULL,
        size         INTEGER NOT NULL,
        mtime_ms     INTEGER NOT NULL,
        fp_mac       INTEGER NOT NULL,
        lang         TEXT NOT NULL,
        symbols      INTEGER NOT NULL DEFAULT 0,
        summary      BLOB,
        summary_fp   INTEGER,
        PRIMARY KEY (project_id, path_mac)
      ) WITHOUT ROWID;

      CREATE TABLE know_defs (
        project_id  TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        name_mac    INTEGER NOT NULL,
        path_mac    INTEGER NOT NULL,
        line        INTEGER NOT NULL,
        body        BLOB NOT NULL
      );
      CREATE INDEX idx_know_defs_name ON know_defs(project_id, name_mac);
      CREATE INDEX idx_know_defs_path ON know_defs(project_id, path_mac);

      CREATE TABLE know_uses (
        project_id  TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        name_mac    INTEGER NOT NULL,
        path_mac    INTEGER NOT NULL,
        lines       TEXT NOT NULL
      );
      CREATE INDEX idx_know_uses_name ON know_uses(project_id, name_mac);
      CREATE INDEX idx_know_uses_path ON know_uses(project_id, path_mac);
    `);
  },
};

/**
 * SP1: how long each command took in each project (item 21.1), beside M1's store and under its keys (D-SP1-01). The
 * command's text is in an AES-256-GCM `body`; the lookup is a 48-bit HMAC of the normalised command under M1's index key
 * (`cmd_mac`, domain `time:`), so no command is on disk in plaintext. Wall time, exit code, date and whether it was a
 * check are plain columns. Rows go with their environment; only the last 20 per command are kept.
 */
const commandTimesSP1: Migration = {
  version: 8,
  name: "command times",
  up(db) {
    db.exec(`
      CREATE TABLE cmd_times (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id  TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        cmd_mac     INTEGER NOT NULL,
        body        BLOB NOT NULL,
        ms          INTEGER NOT NULL,
        exit_code   INTEGER NOT NULL,
        kind        TEXT NOT NULL,
        at          TEXT NOT NULL
      );
      CREATE INDEX idx_cmd_times_cmd ON cmd_times(project_id, cmd_mac, id);
    `);
  },
};

/**
 * Migration 9 (ST1, Ramin's item 31): old sessions. A session can be archived (by the person, or by Cairn after it was
 * untouched for the days the person set) and restored; `restored_at` keeps a restored session from being archived again
 * at once. And it can be deleted for ever, which D-P3-12 had refused: the append-only trigger stays for every event,
 * except those of a session the person asked to delete, written first into `session_deletions` (D-ST1-03). So a bug or
 * a stray SQL statement still cannot remove a recorded event; only the deletion the person confirmed can. Additive:
 * existing sessions are not archived. Memories keep no foreign key to a session (M1), so none goes with it.
 */
const sessionsST1: Migration = {
  version: 9,
  name: "archive and delete sessions",
  up(db) {
    db.exec(`
      ALTER TABLE sessions ADD COLUMN archived_at TEXT;
      ALTER TABLE sessions ADD COLUMN archived_by TEXT;
      ALTER TABLE sessions ADD COLUMN restored_at TEXT;
      CREATE TABLE session_deletions (
        session_id  TEXT PRIMARY KEY,
        asked_at    TEXT NOT NULL
      );
      DROP TRIGGER events_no_delete;
      CREATE TRIGGER events_no_delete BEFORE DELETE ON events
        WHEN NOT EXISTS (SELECT 1 FROM session_deletions d WHERE d.session_id = OLD.session_id)
      BEGIN
        SELECT RAISE(ABORT, 'events is append-only: DELETE is refused');
      END;
    `);
  },
};

/** P4: title source prevents a delayed first-turn suggestion from replacing a manual rename. */
const sessionTitleOwnershipP4: Migration = {
  version: 10,
  name: "session title source",
  up(db) {
    db.exec("ALTER TABLE sessions ADD COLUMN title_source TEXT NOT NULL DEFAULT 'initial' CHECK (title_source IN ('initial', 'suggested', 'manual'))");
  },
};

/** Memory redesign: no legacy rows are inferred or rewritten. Text-bearing bodies are encrypted by the service. */
const memoryContinuity: Migration = {
  version: 11,
  name: "memory continuity projections",
  up(db) {
    db.exec(`
      CREATE TABLE continuity_commands (
        operation_id TEXT PRIMARY KEY, event_id TEXT NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE
      );
      CREATE TABLE continuity_work (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        source_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('open','blocked','waiting','completed')),
        body BLOB NOT NULL, recorded_at TEXT NOT NULL
      );
      CREATE TABLE continuity_steps (
        id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES continuity_work(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('open','blocked','waiting','completed')),
        source_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        evidence_event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
        body BLOB NOT NULL, UNIQUE(work_id, ordinal)
      );
      CREATE TABLE continuity_step_dependencies (
        step_id TEXT NOT NULL REFERENCES continuity_steps(id) ON DELETE CASCADE,
        depends_on TEXT NOT NULL REFERENCES continuity_steps(id) ON DELETE CASCADE,
        PRIMARY KEY(step_id, depends_on), CHECK(step_id <> depends_on)
      );
      CREATE TABLE continuity_attempts (
        id TEXT PRIMARY KEY, step_id TEXT NOT NULL REFERENCES continuity_steps(id) ON DELETE CASCADE,
        source_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('running','completed','interrupted')), result_event_id TEXT REFERENCES events(id) ON DELETE SET NULL,
        body BLOB NOT NULL
      );
      CREATE UNIQUE INDEX idx_continuity_active_attempt ON continuity_attempts(step_id) WHERE status = 'running';
      CREATE TABLE continuity_checkpoints (
        id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL REFERENCES continuity_attempts(id) ON DELETE CASCADE,
        source_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, recorded_at TEXT NOT NULL, body BLOB NOT NULL
      );
      CREATE TABLE continuity_revisions (
        entity_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
        kind TEXT NOT NULL CHECK(kind IN ('decision','artifact','proposal')),
        project_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        work_id TEXT REFERENCES continuity_work(id) ON DELETE CASCADE,
        step_id TEXT REFERENCES continuity_steps(id) ON DELETE CASCADE,
        source_event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        source_kind TEXT NOT NULL CHECK(source_kind IN ('user_confirmed','tool_observed','model_proposed','imported','unknown')),
        state TEXT NOT NULL CHECK(state IN ('confirmed','suggestion','question','observed')),
        observed_at TEXT, recorded_at TEXT NOT NULL, confirmed_at TEXT, effective_from TEXT, effective_until TEXT,
        used_at TEXT, forgotten INTEGER NOT NULL DEFAULT 0 CHECK(forgotten IN (0,1)), body BLOB NOT NULL, PRIMARY KEY(entity_id, revision), UNIQUE(source_event_id, entity_id, revision)
      );
      CREATE INDEX idx_continuity_revisions_scope ON continuity_revisions(project_id, kind, entity_id, revision);
      CREATE TABLE continuity_forgotten (
        entity_id TEXT NOT NULL, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        PRIMARY KEY(entity_id, revision)
      );
      CREATE TABLE continuity_expirations (
        entity_id TEXT NOT NULL, revision INTEGER NOT NULL, project_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE,
        event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, PRIMARY KEY(entity_id, revision, event_id)
      );
      CREATE TABLE continuity_inputs (
        step_id TEXT NOT NULL REFERENCES continuity_steps(id) ON DELETE CASCADE,
        entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY(step_id, entity_id, revision),
        FOREIGN KEY(entity_id, revision) REFERENCES continuity_revisions(entity_id, revision) ON DELETE CASCADE
      );
      CREATE TABLE continuity_passages (
        entity_id TEXT NOT NULL, revision INTEGER NOT NULL, ordinal INTEGER NOT NULL,
        start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL, body BLOB NOT NULL,
        PRIMARY KEY(entity_id, revision, ordinal),
        FOREIGN KEY(entity_id, revision) REFERENCES continuity_revisions(entity_id, revision) ON DELETE CASCADE,
        CHECK(start_offset >= 0 AND end_offset >= start_offset)
      );
      CREATE TABLE continuity_topics (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES environments(id) ON DELETE CASCADE, body BLOB NOT NULL);
      CREATE TABLE continuity_topic_links (
        topic_id TEXT NOT NULL REFERENCES continuity_topics(id) ON DELETE CASCADE,
        entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY(topic_id, entity_id, revision),
        FOREIGN KEY(entity_id, revision) REFERENCES continuity_revisions(entity_id, revision) ON DELETE CASCADE
      );
      CREATE TABLE continuity_classification_jobs (
        source_event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK(status IN ('pending','running','completed','failed')),
        attempts INTEGER NOT NULL DEFAULT 0, lease_until TEXT, lease_token TEXT, started_at TEXT, result BLOB, recorded_at TEXT NOT NULL
      );
    `);
  },
};

/** Rebuildable HMAC terms for encrypted continuity passages. No readable source text is stored in this index. */
const continuitySearch: Migration = {
  version: 12,
  name: "encrypted continuity passage search index",
  up(db) {
    db.exec(`
      CREATE TABLE continuity_passage_terms (
        term INTEGER NOT NULL,
        entity_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        passage_ordinal INTEGER NOT NULL,
        PRIMARY KEY(term, entity_id, revision, passage_ordinal),
        FOREIGN KEY(entity_id, revision, passage_ordinal) REFERENCES continuity_passages(entity_id, revision, ordinal) ON DELETE CASCADE
      );
      CREATE INDEX idx_continuity_passage_terms_source ON continuity_passage_terms(entity_id, revision, passage_ordinal);
      CREATE INDEX idx_continuity_passage_terms_lookup ON continuity_passage_terms(entity_id, revision, term, passage_ordinal);
      CREATE TABLE continuity_revision_terms (
        term INTEGER NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY(term, entity_id, revision),
        FOREIGN KEY(entity_id, revision) REFERENCES continuity_revisions(entity_id, revision) ON DELETE CASCADE
      );
      CREATE INDEX idx_continuity_revision_terms_source ON continuity_revision_terms(entity_id, revision);
      CREATE TABLE continuity_phrase_terms (
        term INTEGER NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL, passage_ordinal INTEGER NOT NULL,
        PRIMARY KEY(term, entity_id, revision, passage_ordinal),
        FOREIGN KEY(entity_id, revision) REFERENCES continuity_revisions(entity_id, revision) ON DELETE CASCADE
      );
      CREATE INDEX idx_continuity_phrase_terms_source ON continuity_phrase_terms(entity_id, revision, passage_ordinal);
      CREATE INDEX idx_continuity_phrase_terms_lookup ON continuity_phrase_terms(entity_id, revision, term, passage_ordinal);
    `);
  },
};

/** Every migration, in order. The highest `version` is the current schema. */
export const MIGRATIONS: readonly Migration[] = [initial, lookupIndexes, appendOnlyEvents, providerAccountsP4, environmentsP11, memoryM1, knowingM2, commandTimesSP1, sessionsST1, sessionTitleOwnershipP4, memoryContinuity, continuitySearch];
