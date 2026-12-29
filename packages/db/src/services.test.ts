import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackupStore, CorruptBackupError, type BackupFs } from "./backups.js";
import { EventStore } from "./event-store.js";
import { SecretInColumnError } from "./guard.js";
import { migrate } from "./migrate.js";
import { createRepositories } from "./repositories.js";
import { createKeyfileEncryptor, SecretStore } from "./secrets.js";
import { SettingsService } from "./settings.js";
import { CairnDatabase, openDatabase, type Row } from "./sqlite.js";

let dir: string;
const dbs: CairnDatabase[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cairn-svc-"));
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

function open(): CairnDatabase {
  const db = openDatabase(join(dir, "test.db"));
  dbs.push(db);
  migrate(db);
  return db;
}

describe("repositories", () => {
  it("creates environments with folders", () => {
    const repos = createRepositories(open());
    const env = repos.environments.create({ name: "web", runsIn: "wsl" });
    repos.environments.addFolder({ environmentId: env.id, path: "C:/proj", worktree: true });
    const folders = repos.environments.folders(env.id);
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatchObject({ path: "C:/proj", worktree: true });
  });

  it("creates sessions, links children and updates the result", () => {
    const repos = createRepositories(open());
    const parent = repos.sessions.create({ title: "lead", mode: "auto", modelId: "big" });
    const child = repos.sessions.create({ title: "worker", mode: "auto", modelId: "small", parentSessionId: parent.id });
    expect(repos.sessions.children(parent.id).map((s) => s.id)).toEqual([child.id]);
    repos.sessions.update(parent.id, { result: "done" });
    expect(repos.sessions.get(parent.id)?.result).toBe("done");
  });

  it("keeps title ownership when manual and first suggested titles equal the fallback", () => {
    const repos = createRepositories(open());
    const manual = repos.sessions.create({ title: "New session", mode: "manual", modelId: "m" });
    repos.sessions.rename(manual.id, "New session");
    expect(repos.sessions.suggestTitle(manual.id, "New session", "Suggested")).toBe(false);

    const suggested = repos.sessions.create({ title: "New session", mode: "manual", modelId: "m" });
    expect(repos.sessions.suggestTitle(suggested.id, "New session", "New session")).toBe(true);
    expect(repos.sessions.suggestTitle(suggested.id, "New session", "Second suggestion")).toBe(false);
  });

  it("stores a model passport and sums usage per session", () => {
    const repos = createRepositories(open());
    const acct = repos.providers.createAccount({ provider: "openai", label: "Mine" });
    repos.providers.addModel({ providerAccountId: acct.id, modelKey: "gpt", displayName: "GPT", passport: { tier: "strong" } });
    expect(repos.providers.models(acct.id)[0]?.passport).toEqual({ tier: "strong" });

    const s = repos.sessions.create({ title: "s", mode: "manual", modelId: "gpt" });
    repos.usage.record({ sessionId: s.id, requestId: "r1", modelId: "gpt", tokensIn: 100, tokensOut: 20, tokensCached: 10, cost: 0.5, currency: "USD", estimated: false });
    repos.usage.record({ sessionId: s.id, requestId: "r2", modelId: "gpt", tokensIn: 50, tokensOut: 5, tokensCached: 0, cost: 0.25, currency: "USD", estimated: true });
    expect(repos.usage.sessionTotals(s.id)).toEqual({ cost: 0.75, tokensIn: 150, tokensOut: 25, tokensCached: 10 });
  });

  it("refuses a secret-shaped value in a provider account or a model passport (brief §5.8)", () => {
    const repos = createRepositories(open());
    expect(() => repos.providers.createAccount({ provider: "openai", label: "sk-" + "a".repeat(30) })).toThrow(SecretInColumnError);
    const acct = repos.providers.createAccount({ provider: "openai", label: "Mine" });
    expect(() =>
      repos.providers.addModel({ providerAccountId: acct.id, modelKey: "k", displayName: "d", passport: { note: "ghp_" + "b".repeat(36) } }),
    ).toThrow(SecretInColumnError);
  });

  it("records and rates an applied lesson, and finishes a check", () => {
    const repos = createRepositories(open());
    const s = repos.sessions.create({ title: "s", mode: "manual", modelId: "m" });
    const lesson = repos.lessons.record({ sessionId: s.id, lessonNumber: "L-ABCD", trigger: "preflight" });
    repos.lessons.rate(lesson.id, true);
    expect(repos.lessons.bySession(s.id)[0]?.helped).toBe(true);

    const check = repos.checks.start({ sessionId: s.id, kind: "test", command: "pnpm test" });
    repos.checks.finish(check.id, { ok: true, exitCode: 0, passed: 42, failed: 0, skipped: 1, durationMs: 1200 });
    expect(repos.checks.bySession(s.id)[0]).toMatchObject({ ok: true, passed: 42, failed: 0 });
  });

  it("keeps the latest task-list snapshot and tracks a tool call's status", () => {
    const repos = createRepositories(open());
    const s = repos.sessions.create({ title: "s", mode: "manual", modelId: "m" });
    repos.taskLists.append({ sessionId: s.id, items: [{ id: "1", text: "a", state: "in_progress" }], inProgressId: "1" });
    repos.taskLists.append({ sessionId: s.id, items: [{ id: "1", text: "a", state: "completed" }], inProgressId: null });
    expect(repos.taskLists.latest(s.id)?.items[0]?.state).toBe("completed");

    repos.toolCalls.create({ sessionId: s.id, callId: "c1", tool: "read_file" });
    repos.toolCalls.setStatus(s.id, "c1", "ok", 7);
    expect(repos.toolCalls.get(s.id, "c1")).toMatchObject({ status: "ok", resultSeq: 7 });
  });
});

describe("structural no-secret guard (brief §5.8)", () => {
  // An obvious fake that also matches a credential shape.
  const KEY = "sk-ant-api03-" + "Z".repeat(48);

  it("refuses a key written through the public API of every domain table, and the guarded set covers them all", () => {
    const db = open();
    const repos = createRepositories(db);
    const settings = new SettingsService(db);

    // One write per domain table that tries to put a key into a text column through the public API.
    const writes: Record<string, () => void> = {
      environments: () => repos.environments.create({ name: KEY }),
      environment_folders: () => repos.environments.addFolder({ environmentId: "e", path: KEY }),
      sessions: () => repos.sessions.create({ title: KEY, mode: "manual", modelId: "m" }),
      tool_calls: () => repos.toolCalls.create({ sessionId: "s", callId: "c", tool: KEY }),
      backups: () => repos.backups.record({ path: KEY, hash: "a".repeat(64), bytes: 1, existed: false }),
      checks: () => repos.checks.start({ sessionId: "s", kind: "test", command: KEY }),
      proofs: () => repos.proofs.create({ sessionId: "s", card: { note: KEY } }),
      task_lists: () => repos.taskLists.append({ sessionId: "s", items: [{ id: "1", text: KEY, state: "pending" }] }),
      provider_accounts: () => repos.providers.createAccount({ provider: "openai", label: KEY }),
      models: () => repos.providers.addModel({ providerAccountId: "p", modelKey: "k", displayName: "d", passport: { note: KEY } }),
      usage: () => repos.usage.record({ sessionId: "s", requestId: KEY, modelId: "m", tokensIn: 0, tokensOut: 0, tokensCached: 0, cost: 0, currency: "USD", estimated: false }),
      lessons_applied: () => repos.lessons.record({ sessionId: "s", lessonNumber: KEY, trigger: "preflight" }),
      ratings: () => repos.ratings.create({ targetType: "session", targetId: KEY, rating: 1 }),
      permission_rules: () => repos.permissionRules.create({ environmentId: "e", tool: "run", pattern: KEY, decision: "allow" }),
      // P11: a variable row holds its name and secret name only; a value-shaped name is refused like any column.
      environment_variables: () => repos.environments.upsertVariable({ environmentId: "e", name: KEY, secretRef: "env:e:var:X" }),
      worktrees: () => repos.environments.addWorktree({ environmentId: "e", sessionId: "s", sourcePath: "C:/r", path: "C:/w", branch: KEY, baseCommit: "a" }),
      settings: () => settings.set("some-key", KEY),
      // ST1: the record that a session was deleted for ever goes through the same guarded write.
      session_deletions: () => repos.sessions.delete(KEY),
    };

    for (const [table, write] of Object.entries(writes)) {
      expect(write, `${table} must refuse a key`).toThrow(SecretInColumnError);
    }

    // The guarded set must be exactly every table except the documented exceptions (events, secrets, memory) and the
    // migration bookkeeping table. If a later migration adds a table, this fails until its guard test is added.
    const tables = db
      .all<Row>("SELECT name FROM sqlite_master WHERE type='table'")
      .map((r) => String(r["name"]))
      .filter((n) => !n.startsWith("sqlite_"));
    // M1: the memory tables hold ciphertext (AES-256-GCM under the master key), 48-bit HMACs and words written by code
    // (how a memory was found, counts); the memory service runs the secret scanner before anything is filed or edited
    // (D-M1-12, proved in packages/core/src/memory/m1-memory.net.test.ts). M2: the project index (know_*) is the same:
    // ciphertext under the master key, HMACs, line numbers and counts; a file the scanner flags is never indexed (D-M2-02).
    // SP1: cmd_times is the same again: the command sealed under the master key, an HMAC, numbers; a command the logs' scanner
    // would redact is never stored (D-SP1-01, proved in packages/core/src/timing/timing.test.ts).
    const exceptions = new Set(["events", "secrets", "_migrations", "memories", "memory_terms", "memory_links", "memory_tombstones", "memory_events", "know_projects", "know_files", "know_defs", "know_uses", "cmd_times", "continuity_passage_terms", "continuity_revision_terms", "continuity_phrase_terms"]);
    // Continuity tables hold ciphertext and structured identifiers, like M1. Their service validates and scans
    // inputs before writing; a direct regression for that contract lives in continuity.test.ts.
    for (const table of ["continuity_commands", "continuity_work", "continuity_steps", "continuity_step_dependencies", "continuity_attempts", "continuity_checkpoints", "continuity_revisions", "continuity_forgotten", "continuity_expirations", "continuity_inputs", "continuity_passages", "continuity_topics", "continuity_topic_links", "continuity_classification_jobs"]) exceptions.add(table);
    const domain = new Set(tables.filter((t) => !exceptions.has(t)));
    expect(new Set(Object.keys(writes))).toEqual(domain);
  });

  it("does not scrub the events log: a key in a message is kept as the session record (redaction is upstream)", () => {
    // The events table is the one exception: it is the raw session record. Redacting a key in a tool input or output
    // is the tools layer's job (P6, brief §5.8); the log itself is local and un-scrubbed by design.
    const db = open();
    const events = new EventStore(db);
    const s = createRepositories(db).sessions.create({ title: "s", mode: "manual", modelId: "m" }).id;
    expect(() => events.append(s, { type: "message.user", payload: { text: `my key is ${KEY}`, attachments: [], lang: "en" } })).not.toThrow();
    expect(events.verifyIntegrity(s).ok).toBe(true);
  });
});

describe("settings service", () => {
  it("stores and reads JSON values", () => {
    const settings = new SettingsService(open());
    expect(settings.getOr("theme", "system")).toBe("system");
    settings.set("theme", "dark");
    settings.set("window", { w: 1280, h: 820 });
    expect(settings.get("theme")).toBe("dark");
    expect(settings.get("window")).toEqual({ w: 1280, h: 820 });
    expect(settings.all()).toEqual({ theme: "dark", window: { w: 1280, h: 820 } });
    settings.delete("theme");
    expect(settings.has("theme")).toBe(false);
  });
});

describe("secure storage", () => {
  function store(db: CairnDatabase): SecretStore {
    return new SecretStore(db, createKeyfileEncryptor(join(dir, "secret.key")));
  }

  it("round-trips a secret and lists names but never values", () => {
    const db = open();
    const secrets = store(db);
    secrets.set("anthropic:acct1", "my-secret-value");
    expect(secrets.get("anthropic:acct1")).toBe("my-secret-value");
    expect(secrets.list()).toEqual(["anthropic:acct1"]);
    secrets.delete("anthropic:acct1");
    expect(secrets.has("anthropic:acct1")).toBe(false);
  });

  it("cannot decrypt with a different key", () => {
    const db = open();
    store(db).set("k", "value");
    const wrong = new SecretStore(db, createKeyfileEncryptor(join(dir, "other.key")));
    expect(() => wrong.get("k")).toThrow();
  });

  it("PROOF: a stored secret's plaintext appears in no table (brief §3.5)", () => {
    const db = open();
    const secrets = store(db);
    // An obvious fake that also matches a credential shape.
    const marker = "sk-ant-api03-" + "Z".repeat(64);
    secrets.set("anthropic:acct1", marker);

    const tables = db.all<Row>("SELECT name FROM sqlite_master WHERE type='table'").map((r) => String(r["name"]));
    let cellsScanned = 0;
    for (const table of tables) {
      for (const row of db.all<Row>(`SELECT * FROM "${table}"`)) {
        for (const value of Object.values(row)) {
          cellsScanned++;
          const text = value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : String(value ?? "");
          expect(text.includes(marker), `${table} leaked the plaintext`).toBe(false);
        }
      }
    }
    expect(cellsScanned).toBeGreaterThan(0);
    // Yet the secret itself is still retrievable through the service.
    expect(secrets.get("anthropic:acct1")).toBe(marker);
  });
});

describe("content-addressed backup store", () => {
  it("addresses content by sha256, shards by the first two hex, and de-duplicates", () => {
    const backups = new BackupStore(join(dir, "backups"));
    const bytes = Buffer.from("hello world");
    const first = backups.put(bytes);
    expect(first.existed).toBe(false);
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(backups.pathFor(first.hash).replace(/\\/g, "/")).toContain(`/${first.hash.slice(0, 2)}/${first.hash}`);

    const again = backups.put(bytes);
    expect(again).toMatchObject({ hash: first.hash, existed: true });

    expect(Buffer.from(backups.get(first.hash)).toString()).toBe("hello world");
    expect(backups.put(Buffer.from("different")).hash).not.toBe(first.hash);
  });

  it("read verifies the hash and refuses a damaged file", () => {
    const backups = new BackupStore(join(dir, "backups"));
    const { hash } = backups.put(Buffer.from("original content"));
    // Damage the stored blob on disk.
    writeFileSync(backups.pathFor(hash), Buffer.from("tampered content!"));
    expect(() => backups.get(hash)).toThrow(CorruptBackupError);
  });

  it("accepts a racing writer that created the file first — one correct file (same content)", async () => {
    // Simulate another process winning the race: our rename fails, but by then the destination exists with the same
    // content (same hash). The store must accept it (existed: true), not error or write a second copy.
    const { sha256Hex } = await import("./checksum.js");
    const bytes = Buffer.from("raced content");
    const hash = sha256Hex(bytes);
    const dest = join("/root", hash.slice(0, 2), hash);
    let destLanded = false;
    const raceFs: BackupFs = {
      exists: (p) => (p === dest ? destLanded : false),
      mkdirRecursive: () => {},
      writeFile: () => {},
      rename: () => {
        destLanded = true; // as if a concurrent writer committed the identical content first
        throw new Error("EEXIST: another writer won the race");
      },
      readFile: () => {
        throw new Error("not reached");
      },
      size: () => undefined,
      remove: () => {},
    };
    expect(new BackupStore("/root", raceFs).put(bytes)).toMatchObject({ hash, existed: true });
  });

  it("a writer ended mid-write leaves no file under a final name (temp + rename is atomic)", () => {
    // A fake filesystem that records every write and makes the rename fail, as if the process died at that point.
    const written = new Set<string>();
    const crashFs: BackupFs = {
      exists: (p) => written.has(p),
      mkdirRecursive: () => {},
      writeFile: (p) => void written.add(p),
      rename: () => {
        throw new Error("process died before rename");
      },
      readFile: () => {
        throw new Error("not reached");
      },
      size: () => undefined,
      remove: (p) => void written.delete(p),
    };
    const backups = new BackupStore("/root", crashFs);
    expect(() => backups.put(Buffer.from("half a backup"))).toThrow(/rename/);
    // Nothing was left under the final (content-addressed) name; a .tmp was written and then removed on the failure.
    for (const path of written) expect(path.endsWith(".tmp")).toBe(true);
    expect(written.size).toBe(0); // the temp was cleaned up
  });
});
