import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventStore } from "./event-store.js";
import { exportSessionChatJsonl, exportSessionEventsJsonl, importSessionEventsJsonl } from "./export.js";
import { DatabaseTooNewError, latestVersion, migrate, MIGRATIONS } from "./migrate.js";
import { createRepositories } from "./repositories.js";
import { createKeyfileEncryptor, SecretStore } from "./secrets.js";
import { SettingsService } from "./settings.js";
import { CairnDatabase, openDatabase, type Row } from "./sqlite.js";
import { ulid } from "./ulid.js";

let dir: string;
const dbs: CairnDatabase[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cairn-db-"));
});
afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      // already closed
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

function open(name = "test.db"): CairnDatabase {
  const db = openDatabase(join(dir, name));
  dbs.push(db);
  return db;
}

/** The schema as SQLite records it, minus the migration bookkeeping table, for a structural comparison. */
function schema(db: CairnDatabase): string[] {
  return db
    .all<Row>(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name != '_migrations' ORDER BY type, name",
    )
    .map((r) => `${String(r["type"])} ${String(r["name"])} ${String(r["sql"])}`);
}

function newSession(db: CairnDatabase): string {
  return createRepositories(db).sessions.create({ title: "s", mode: "manual", modelId: "m" }).id;
}

describe("migrations", () => {
  it("upgrades a populated version 10 without inventing continuity or modifying event history", () => {
    const db = open();
    migrate(db, { to: 10 });
    const session = newSession(db);
    const events = new EventStore(db);
    const original = events.append(session, { type: "message.user", payload: { text: "Maybe use SQLite", attachments: [], lang: "en" } });
    migrate(db);
    expect(db.userVersion).toBe(12);
    expect(events.read(session)).toEqual([original]);
    expect(db.get<Row>("SELECT count(*) AS n FROM continuity_revisions")?.["n"]).toBe(0);
    expect(db.get<Row>("SELECT count(*) AS n FROM continuity_work")?.["n"]).toBe(0);
    expect(events.verifyIntegrity(session).ok).toBe(true);
  });

  it("brings an empty database to the latest version and records each migration", () => {
    const db = open();
    const result = migrate(db);
    expect(result).toEqual({ from: 0, to: latestVersion(), applied: MIGRATIONS.map(({ version }) => version) });
    expect(db.userVersion).toBe(latestVersion());
    const applied = db.all<Row>("SELECT version FROM _migrations ORDER BY version").map((r) => Number(r["version"]));
    expect(applied).toEqual(MIGRATIONS.map(({ version }) => version));
  });

  it("migration 4 upgrades a version-3 database with rows in it: accounts get a format, models stay enabled", () => {
    const db = open();
    migrate(db, { to: 3 });
    db.run("INSERT INTO provider_accounts (id, provider, label, base_url, secret_ref, created_at, updated_at) VALUES ('a', 'openai', 'Old', NULL, NULL, 't', 't')");
    db.run("INSERT INTO models (id, provider_account_id, model_key, display_name, passport, created_at, updated_at) VALUES ('m', 'a', 'k', 'K', '{}', 't', 't')");
    expect(migrate(db).applied).toEqual(MIGRATIONS.map(({ version }) => version).filter((version) => version > 3));
    expect(db.get<Row>("SELECT format FROM provider_accounts WHERE id = 'a'")?.["format"]).toBe("openai");
    expect(db.get<Row>("SELECT enabled FROM models WHERE id = 'm'")?.["enabled"]).toBe(1);
  });

  it("creates every table of brief §3.5", () => {
    const db = open();
    migrate(db);
    const tables = new Set(
      db.all<Row>("SELECT name FROM sqlite_master WHERE type='table'").map((r) => String(r["name"])),
    );
    for (const t of [
      "environments",
      "environment_folders",
      "sessions",
      "events",
      "tool_calls",
      "backups",
      "checks",
      "proofs",
      "task_lists",
      "provider_accounts",
      "models",
      "usage",
      "lessons_applied",
      "ratings",
      "permission_rules",
      "settings",
      "secrets",
    ]) {
      expect(tables.has(t), t).toBe(true);
    }
  });

  it("is idempotent — a second run applies nothing", () => {
    const db = open();
    migrate(db);
    const v = latestVersion();
    expect(migrate(db)).toEqual({ from: v, to: v, applied: [] });
  });

  it("migrating from each earlier version reaches the same schema as from empty", () => {
    const fromEmpty = open("empty.db");
    migrate(fromEmpty);

    const stepwise = open("stepwise.db");
    migrate(stepwise, { to: 1 });
    expect(stepwise.userVersion).toBe(1);
    migrate(stepwise, { to: 2 });
    expect(stepwise.userVersion).toBe(2);
    migrate(stepwise); // the rest, to latest

    expect(schema(stepwise)).toEqual(schema(fromEmpty));
  });

  it("rejects a non-contiguous migration list", () => {
    const db = open();
    expect(() => migrate(db, { migrations: [MIGRATIONS[1]!] })).toThrow(/contiguous/);
  });

  it("refuses a database newer than the app and leaves it untouched (brief §7.5)", () => {
    const db = open();
    migrate(db);
    db.userVersion = 999; // as if written by a future build
    expect(() => migrate(db)).toThrow(DatabaseTooNewError);
    // Untouched: the version is unchanged and a known table still stands.
    expect(db.userVersion).toBe(999);
    expect(db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='events'")).toBeDefined();
  });

  it("a migration that throws leaves the database at the previous version with its data intact", () => {
    const db = open();
    const good = {
      version: 1,
      name: "good",
      up(d: CairnDatabase) {
        d.exec("CREATE TABLE t (id TEXT PRIMARY KEY);");
        d.run("INSERT INTO t (id) VALUES ('keep')");
      },
    };
    const bad = {
      version: 2,
      name: "bad",
      up(d: CairnDatabase) {
        d.exec("CREATE TABLE u (id TEXT PRIMARY KEY);");
        throw new Error("boom halfway");
      },
    };
    expect(() => migrate(db, { migrations: [good, bad] })).toThrow(/boom/);
    expect(db.userVersion).toBe(1); // rolled back to after `good`
    expect(db.get<Row>("SELECT id FROM t")?.["id"]).toBe("keep"); // data from `good` intact
    expect(db.get("SELECT name FROM sqlite_master WHERE name='u'")).toBeUndefined(); // `bad` fully rolled back
    const applied = db.all<Row>("SELECT version FROM _migrations ORDER BY version").map((r) => Number(r["version"]));
    expect(applied).toEqual([1]); // no row for the failed migration
  });
});

describe("append-only events (brief §3.4)", () => {
  function store(db: CairnDatabase): EventStore {
    migrate(db);
    return new EventStore(db);
  }

  it("refuses UPDATE and DELETE on events in the database itself", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    events.append(s, { type: "turn.started", payload: { trigger: "user" } });
    expect(() => db.run("UPDATE events SET type = 'x' WHERE session_id = ?", s)).toThrow(/append-only/);
    expect(() => db.run("DELETE FROM events WHERE session_id = ?", s)).toThrow(/append-only/);
    expect(events.count(s)).toBe(1);
  });

  it("refuses UPDATE and DELETE on the migration log", () => {
    const db = open();
    migrate(db);
    expect(() => db.run("UPDATE _migrations SET name = 'x' WHERE version = 1")).toThrow(/append-only/);
    expect(() => db.run("DELETE FROM _migrations WHERE version = 1")).toThrow(/append-only/);
  });
});

describe("event store", () => {
  function store(db: CairnDatabase): EventStore {
    migrate(db);
    return new EventStore(db);
  }

  it("assigns a gap-free, increasing sequence from 0", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    const a = events.append(s, { type: "turn.started", payload: { trigger: "user" } });
    const b = events.append(s, { type: "turn.ended", payload: { reason: "stop", steps: 1 } });
    expect(a.seq).toBe(0);
    expect(b.seq).toBe(1);
    expect(events.lastSeq(s)).toBe(1);
    expect(events.count(s)).toBe(2);
  });

  it("stamps a verifiable checksum and passes an integrity check", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    for (let i = 0; i < 50; i++) {
      events.append(s, { type: "message.model.delta", payload: { text: `d${i}`, modelId: "m" } });
    }
    const report = events.verifyIntegrity(s);
    expect(report).toEqual({ ok: true, count: 50 });
  });

  it("appendMany writes a contiguous batch in one transaction", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    const batch = events.appendMany(s, [
      { type: "message.user", payload: { text: "hi", attachments: [], lang: "en" } },
      { type: "message.model.delta", payload: { text: "he", modelId: "m" } },
      { type: "message.model.delta", payload: { text: "llo", modelId: "m" } },
    ]);
    expect(batch.map((e) => e.seq)).toEqual([0, 1, 2]);
    expect(events.verifyIntegrity(s).ok).toBe(true);
  });

  it("refuses a batch with any invalid payload, writing none of it", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    expect(() =>
      events.appendMany(s, [
        { type: "turn.started", payload: { trigger: "user" } },
        // @ts-expect-error — an invalid trigger must be rejected by the payload schema
        { type: "turn.started", payload: { trigger: "nope" } },
      ]),
    ).toThrow();
    expect(events.count(s)).toBe(0);
  });

  it("detects a corrupted checksum (a row with a wrong checksum, inserted directly)", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    events.append(s, { type: "message.user", payload: { text: "one", attachments: [], lang: "en" } });
    // events cannot be UPDATEd (append-only), so corruption is simulated by a direct INSERT with a bad checksum.
    db.run(
      `INSERT INTO events (id, session_id, seq, type, v, ts, turn_id, step_id, parent_id, payload, checksum)
       VALUES (?, ?, 1, 'message.user', 1, '2026-11-12T00:00:00.000Z', NULL, NULL, NULL, ?, ?)`,
      "01JBXR8Z0000000000000000CC",
      s,
      JSON.stringify({ text: "two", attachments: [], lang: "en" }),
      "0".repeat(64),
    );
    expect(events.verifyIntegrity(s)).toMatchObject({ ok: false, reason: "checksum", badSeq: 1 });
  });

  it("detects a missing event as a sequence gap (a skipped seq, inserted directly)", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    events.append(s, { type: "turn.started", payload: { trigger: "user" } }); // seq 0
    db.run(
      `INSERT INTO events (id, session_id, seq, type, v, ts, turn_id, step_id, parent_id, payload, checksum)
       VALUES (?, ?, 2, 'turn.started', 1, '2026-11-12T00:00:00.000Z', NULL, NULL, NULL, ?, ?)`,
      "01JBXR8Z0000000000000000DD",
      s,
      JSON.stringify({ trigger: "user" }),
      "0".repeat(64),
    );
    expect(events.verifyIntegrity(s)).toMatchObject({ ok: false, reason: "gap", badSeq: 2 });
  });
});

describe("JSONL export / import", () => {
  function seed(db: CairnDatabase): string {
    migrate(db);
    const events = new EventStore(db);
    const s = newSession(db);
    events.append(s, {
      type: "session.created",
      payload: { environmentId: ulid(), folders: ["C:/proj"], title: "demo", mode: "manual", modelId: "m" },
    });
    events.append(s, { type: "message.user", payload: { text: "سلام", attachments: [], lang: "fa" } });
    events.append(s, { type: "message.model.delta", payload: { text: "Hel", modelId: "m" } });
    events.append(s, { type: "message.model.delta", payload: { text: "lo", modelId: "m" } });
    events.append(s, { type: "message.model.completed", payload: { messageId: ulid(), modelId: "m", stopReason: "stop" } });
    return s;
  }

  it("round-trips: export, import into a fresh database, export again is identical", () => {
    const src = open("src.db");
    const s = seed(src);
    const jsonl = exportSessionEventsJsonl(src, s);
    expect(jsonl.trim().split("\n")).toHaveLength(5);

    const dst = open("dst.db");
    migrate(dst);
    const result = importSessionEventsJsonl(dst, jsonl);
    expect(result).toEqual({ sessionId: s, count: 5 });

    expect(exportSessionEventsJsonl(dst, s)).toBe(jsonl);
    expect(new EventStore(dst).verifyIntegrity(s).ok).toBe(true);
  });

  it("refuses an export whose checksum was altered", () => {
    const src = open("src.db");
    const s = seed(src);
    const lines = exportSessionEventsJsonl(src, s).trim().split("\n");
    const first = JSON.parse(lines[0]!) as { checksum: string };
    first.checksum = "0".repeat(64);
    lines[0] = JSON.stringify(first);
    const dst = open("dst.db");
    migrate(dst);
    expect(() => importSessionEventsJsonl(dst, lines.join("\n"))).toThrow(/checksum/);
  });

  it("contains only the session's events — no stored key, no provider account, no machine path (brief §3.5)", () => {
    const src = open("exp.db");
    const s = seed(src);
    // Things that live outside the event log and must not leak into the export:
    const marker = "sk-ant-api03-" + "Z".repeat(48);
    new SecretStore(src, createKeyfileEncryptor(join(dir, "k.key"))).set("anthropic:acct", marker);
    createRepositories(src).providers.createAccount({ provider: "openai", label: "Mine", baseUrl: "https://keys.example/v1" });
    new SettingsService(src).set("lastDir", "C:/Users/SOMEPROFILE/projects");

    const jsonl = exportSessionEventsJsonl(src, s);
    expect(jsonl.trim().split("\n")).toHaveLength(5); // exactly the 5 events, nothing else
    expect(jsonl).not.toContain(marker); // the secret is in the secrets table, not the log
    expect(jsonl).not.toContain("keys.example"); // the provider account is not in the log
    expect(jsonl).not.toContain("SOMEPROFILE"); // a machine path kept in settings is not in the log
  });

  it("projects to a chat transcript, coalescing model deltas", () => {
    const src = open("src.db");
    const s = seed(src);
    const chat = exportSessionChatJsonl(src, s)
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { role: string; content: string });
    expect(chat).toEqual([
      { role: "user", content: "سلام", lang: "fa" },
      { role: "assistant", content: "Hello", modelId: "m" },
    ]);
  });
});
