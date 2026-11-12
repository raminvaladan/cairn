import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventStore } from "./event-store.js";
import { exportSessionChatJsonl, exportSessionEventsJsonl, importSessionEventsJsonl } from "./export.js";
import { latestVersion, migrate, MIGRATIONS } from "./migrate.js";
import { createRepositories } from "./repositories.js";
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
  it("brings an empty database to the latest version and records each migration", () => {
    const db = open();
    const result = migrate(db);
    expect(result).toEqual({ from: 0, to: latestVersion(), applied: [1, 2] });
    expect(db.userVersion).toBe(2);
    const applied = db.all<Row>("SELECT version FROM _migrations ORDER BY version").map((r) => Number(r["version"]));
    expect(applied).toEqual([1, 2]);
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
    expect(migrate(db)).toEqual({ from: 2, to: 2, applied: [] });
  });

  it("migrating from each earlier version reaches the same schema as from empty", () => {
    const fromEmpty = open("empty.db");
    migrate(fromEmpty);

    const stepwise = open("stepwise.db");
    migrate(stepwise, { to: 1 });
    expect(stepwise.userVersion).toBe(1);
    migrate(stepwise, { to: 2 });

    expect(schema(stepwise)).toEqual(schema(fromEmpty));
  });

  it("rejects a non-contiguous migration list", () => {
    const db = open();
    expect(() => migrate(db, { migrations: [MIGRATIONS[1]!] })).toThrow(/contiguous/);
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

  it("detects a tampered payload as a checksum failure", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    events.append(s, { type: "message.user", payload: { text: "one", attachments: [], lang: "en" } });
    events.append(s, { type: "message.user", payload: { text: "two", attachments: [], lang: "en" } });
    db.run("UPDATE events SET payload = ? WHERE session_id = ? AND seq = 1", JSON.stringify({ text: "EDITED", attachments: [], lang: "en" }), s);
    expect(events.verifyIntegrity(s)).toMatchObject({ ok: false, reason: "checksum", badSeq: 1 });
  });

  it("detects a missing event as a sequence gap", () => {
    const db = open();
    const events = store(db);
    const s = newSession(db);
    for (let i = 0; i < 3; i++) events.append(s, { type: "turn.started", payload: { trigger: "user" } });
    db.run("DELETE FROM events WHERE session_id = ? AND seq = 1", s);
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
