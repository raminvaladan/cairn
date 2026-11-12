import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BackupStore } from "./backups.js";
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
});
