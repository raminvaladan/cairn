/**
 * The P4 key proof (brief §12 P4, §4.3): a user's API key appears in no log line, no database table, no export and no
 * message between processes other than the one place it is needed.
 *
 * The real code of all three hops runs here in one process: main's provider handlers (`apps/desktop/src/main/ipc.ts`,
 * the renderer → main boundary), main's core supervisor (`core-supervisor.ts`, main → core), and the core's server
 * (`@cairn/core`), wired through an in-memory "utility process" that records every message each way. Logs are real
 * files written by `@cairn/logging`. The fake provider (7313) checks the key arrives where it should.
 *
 * Every path is exercised: network settings, adding a key (good and wrong), listing, ticking models, the connection
 * test (direct and through the system proxy), the capability probe, chats (plain, dropped and retried, failed on a
 * revoked key), removing an account, a core restart, and the session export. Then every place is searched.
 * The packaged-app half of the proof (the real window, preload and utility process) is tests/e2e/secure-storage.spec.ts.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createLogger } from "@cairn/logging";
import { Channel, PROTOCOL_VERSION, type CoreToMain, type MainToCore } from "@cairn/protocol";
import { createCoreServer } from "@cairn/core";
import { exportSessionChatJsonl, exportSessionEventsJsonl, openDatabase } from "@cairn/db";
import { FakeProvider } from "@cairn/providers/fake";
import { CoreSupervisor, type CoreChild } from "../apps/desktop/src/main/core-supervisor.js";
import { createProviderHandlers } from "../apps/desktop/src/main/ipc.js";

// Made-up placeholders, distinctive so a search cannot match by accident, and NOT shaped like a real key, so the
// logger's shape-based redaction cannot hide a leak: if one shows up, a code path wrote it.
const MARKER = "PLACEHOLDER.marker.key.not.real.73QX";
const WRONG = "PLACEHOLDER.wrong.key.not.real.91ZB";

interface Hop {
  hop: "renderer→main" | "main→renderer" | "main→core" | "core→main";
  kind: string;
  text: string;
}

const root = mkdtempSync(join(tmpdir(), "cairn-keyleak-"));
const dataDir = join(root, "data");
const logDir = join(dataDir, "logs");
const fake = new FakeProvider({ script: {} });
afterAll(async () => {
  await fake.stop();
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {
    // Windows may hold the just-closed SQLite file a moment longer; the temp folder is left to the OS.
  }
});

describe("P4 proof: a planted key appears only where it is needed", () => {
  it("exercises every path, then finds the key in no log, table, file, export or other message", async () => {
    await fake.start(7313);
    const traffic: Hop[] = [];
    const record = (hop: Hop["hop"], m: unknown): void => {
      const kind = typeof m === "object" && m && "kind" in m ? String((m as { kind: unknown }).kind) : hop === "renderer→main" || hop === "main→renderer" ? "(bridge)" : "?";
      traffic.push({ hop, kind, text: JSON.stringify(m) });
    };
    const mainLog = createLogger({ dir: logDir, name: "main", src: "main" });
    const coreLog = createLogger({ dir: logDir, name: "core", src: "core" });

    // An in-memory utility process: the real core server behind the CoreChild interface main uses.
    const servers: ReturnType<typeof createCoreServer>[] = [];
    function fork(): CoreChild {
      const listeners: { message: ((m: unknown) => void)[]; exit: ((c: number) => void)[] } = { message: [], exit: [] };
      const server = createCoreServer({
        runtime: "electron",
        log: coreLog,
        send: (m: CoreToMain) => {
          record("core→main", m);
          const copy = structuredClone(m);
          setImmediate(() => listeners.message.forEach((l) => l(copy)));
        },
      });
      servers.push(server);
      setImmediate(() => server.hello());
      return {
        pid: 4242,
        postMessage(m: MainToCore) {
          record("main→core", m);
          const copy = structuredClone(m);
          setImmediate(() => void server.handle(copy));
        },
        on(event: "message" | "exit", listener: (x: never) => void) {
          (listeners[event] as ((x: never) => void)[]).push(listener);
          return this;
        },
        kill() {
          server.close();
          setImmediate(() => listeners.exit.forEach((l) => l(0)));
          return true;
        },
      } as CoreChild;
    }

    const resolvedProxies: string[] = [];
    const supervisor = new CoreSupervisor({
      fork,
      log: mainLog,
      baseBackoffMs: 10,
      resolveProxy: async (url) => {
        resolvedProxies.push(new URL(url).host);
        return "DIRECT";
      },
    });
    supervisor.start();
    supervisor.setMasterKey(randomBytes(32).toString("hex"));
    await supervisor.whenReady(5_000);

    const handlers = createProviderHandlers(
      {
        list: () => supervisor.listProviders(dataDir),
        add: (input) => supervisor.addProvider(dataDir, input),
        test: (id) => supervisor.testProvider(dataDir, id),
        setModels: (id, keys) => supervisor.setProviderModels(dataDir, id, keys),
        remove: (id) => supervisor.removeProvider(dataDir, id),
        setKey: (id, k) => supervisor.setProviderKey(dataDir, id, k),
        getNetwork: () => supervisor.getNetwork(dataDir),
        setNetwork: (s) => supervisor.setNetwork(dataDir, s),
      },
      mainLog,
    );
    const call = async (channel: string, payload: unknown): Promise<Record<string, unknown>> => {
      record("renderer→main", { channel, payload });
      const handler = handlers[channel];
      if (!handler) throw new Error(`no handler for ${channel}`);
      const reply = (await handler(payload)) as Record<string, unknown>;
      record("main→renderer", { channel, reply });
      return reply;
    };
    const v = PROTOCOL_VERSION;

    // ── Every path ──────────────────────────────────────────────────────────────────────────────────────────────
    fake.load({
      acceptKeys: [MARKER],
      models: [{ id: "claude-haiku-5-5" }, { id: "mystery-model" }],
      turns: [
        { reply: { kind: "tool_calls", calls: [{ name: "cairn_probe", arguments: '{"word":"cairn"}' }] } }, // probe
        { reply: { kind: "text", text: "First answer." } },
        { reply: { kind: "text", text: "Second answer, cut and retried." }, delivery: { dropAfterEvents: 5 } },
        { reply: { kind: "text", text: "Second answer, cut and retried." } },
      ],
    });
    const network = await call(Channel.networkGet, { v });
    expect(network).toMatchObject({ ok: true, settings: { proxy: { mode: "system" } } });
    await call(Channel.networkSet, { v, settings: { ...(network["settings"] as object), maxAttempts: 3 } });

    const wrong = await call(Channel.providersAdd, { v, input: { provider: "custom", format: "openai", label: "Wrong", baseUrl: fake.baseUrl, apiKey: WRONG } });
    expect(wrong).toMatchObject({ ok: true, outcome: { ok: false, report: { failure: { kind: "auth" } } } });

    const added = await call(Channel.providersAdd, { v, input: { provider: "anthropic", format: "anthropic", label: "Mine", baseUrl: fake.baseUrl, apiKey: MARKER } });
    expect(added).toMatchObject({ ok: true, outcome: { ok: true, account: { hasKey: true } } });
    const accountId = ((added["outcome"] as { account: { id: string } }).account).id;
    expect(await call(Channel.providersSetModels, { v, accountId, modelKeys: ["claude-haiku-5-5", "mystery-model"] })).toEqual({ v, ok: true });
    const listed = await call(Channel.providersList, { v });
    expect(listed).toMatchObject({ ok: true, accounts: [{ id: accountId, hasKey: true }] });
    expect(await call(Channel.providersTest, { v, accountId })).toMatchObject({ ok: true, report: { ok: true } });

    // The core's own paths (P5 drives these; here directly on the live core).
    const service = servers.at(-1)?.providers(dataDir);
    if (!service) throw new Error("no core");
    await service.probe(accountId, "mystery-model");
    const db = (service as unknown as { o: { opened: import("@cairn/db").OpenedDatabase } }).o.opened;
    const session = db.repos.sessions.create({ title: "key proof", mode: "manual", modelId: "claude-haiku-5-5" });
    const request = { system: [{ text: "Brief.", layer: "stable" as const }], tools: [], messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "Hello" }] }], maxOutputTokens: 64 };
    for (let i = 0; i < 2; i++) for await (const e of service.chat({ accountId, modelKey: "claude-haiku-5-5", request, sessionId: session.id })) void e;
    fake.load({ acceptKeys: ["PLACEHOLDER.someone.else"] }); // the key is revoked: a chat fails with auth
    let failed = "";
    for await (const e of service.chat({ accountId, modelKey: "claude-haiku-5-5", request, sessionId: session.id })) if (e.type === "failed") failed = e.failure.kind;
    expect(failed).toBe("auth");
    // P14b: the key entered again (a sign-in that ended) travels the same way, once, and never comes back.
    fake.load({ acceptKeys: [MARKER], models: [{ id: "claude-haiku-5-5" }] });
    expect(await call(Channel.providersSetKey, { v, accountId, apiKey: MARKER })).toMatchObject({ ok: true, report: { ok: true } });

    // A second account, removed again: its stored key goes with it.
    fake.load({ acceptKeys: [MARKER], models: [{ id: "x" }] });
    const second = await call(Channel.providersAdd, { v, input: { provider: "custom", format: "openai", label: "Second", baseUrl: fake.baseUrl, apiKey: MARKER } });
    const secondId = ((second["outcome"] as { account: { id: string } }).account).id;
    const secretsBefore = db.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM secrets")?.n;
    expect(await call(Channel.providersRemove, { v, accountId: secondId })).toEqual({ v, ok: true });
    expect(db.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM secrets")?.n).toBe((secretsBefore ?? 0) - 1);

    // A core restart: the new core gets the master key once, and the stored key still works.
    const unlocksBefore = traffic.filter((t) => t.kind === "secure.unlock").length;
    supervisor["child"]?.kill();
    await new Promise((r) => setTimeout(r, 50));
    await supervisor.whenReady(5_000);
    expect(traffic.filter((t) => t.kind === "secure.unlock").length).toBe(unlocksBefore + 1);
    expect(await call(Channel.providersTest, { v, accountId })).toMatchObject({ ok: true, report: { ok: true } });

    supervisor.stop();
    for (const s of servers) s.close();

    // ── The search ──────────────────────────────────────────────────────────────────────────────────────────────
    const keyAt = (key: string, hops: Hop[]): string[] => hops.filter((t) => t.text.includes(key)).map((t) => `${t.hop} ${t.kind}${t.kind === "(bridge)" ? ` ${JSON.parse(t.text).channel as string}` : ""}`);
    // 1. Messages between processes: only the add request (renderer → main) and its one message to the core, and (P14b)
    // the key entered again, the same way.
    expect(keyAt(MARKER, traffic)).toEqual([
      `renderer→main (bridge) ${Channel.providersAdd}`,
      "main→core providers.add",
      `renderer→main (bridge) ${Channel.providersSetKey}`,
      "main→core providers.key.set",
      `renderer→main (bridge) ${Channel.providersAdd}`,
      "main→core providers.add",
    ]);
    expect(keyAt(WRONG, traffic)).toEqual([`renderer→main (bridge) ${Channel.providersAdd}`, "main→core providers.add"]);
    expect(traffic.filter((t) => t.hop === "core→main" || t.hop === "main→renderer").some((t) => t.text.includes("PLACEHOLDER."))).toBe(false);

    // 2. Logs: every file main and the core wrote.
    const logs = readdirSync(logDir).map((f) => readFileSync(join(logDir, f), "utf8"));
    expect(logs.join("\n").length).toBeGreaterThan(1_000); // they really logged these paths
    for (const key of [MARKER, WRONG]) expect(logs.some((l) => l.includes(key))).toBe(false);

    // 3. Every table, every column (blobs as text and hex), and the raw database files.
    const check = openDatabase(join(dataDir, "cairn.db"));
    const tables = check.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(["provider_accounts", "models", "usage", "secrets", "events", "settings"]));
    const hexMarker = Buffer.from(MARKER).toString("hex");
    for (const table of tables) {
      for (const row of check.all(`SELECT * FROM "${table}"`)) {
        for (const value of Object.values(row)) {
          const text = value instanceof Uint8Array ? `${Buffer.from(value).toString("utf8")} ${Buffer.from(value).toString("hex")}` : String(value);
          expect(text.includes(MARKER) || text.includes(WRONG) || text.includes(hexMarker), `key in ${table}`).toBe(false);
        }
      }
    }
    expect(check.get<{ n: number }>("SELECT COUNT(*) AS n FROM secrets")?.n).toBe(1); // stored, as ciphertext
    // Both exports of the session: the lossless event stream and the chat projection.
    const exported = exportSessionEventsJsonl(check, session.id) + exportSessionChatJsonl(check, session.id);
    expect(exported).toContain("usage.recorded");
    check.close();
    for (const f of readdirSync(dataDir).filter((f) => f.startsWith("cairn.db"))) {
      const bytes = readFileSync(join(dataDir, f));
      expect(bytes.includes(MARKER) || bytes.includes(WRONG), `key in ${f}`).toBe(false);
    }

    // 4. The export.
    expect(exported.includes(MARKER) || exported.includes(WRONG)).toBe(false);

    // 5. And it did travel to the provider, in a header: every request after it was added carried it.
    expect(fake.history.filter((r) => r.keyAccepted).length).toBeGreaterThanOrEqual(10);
    expect(resolvedProxies.length).toBeGreaterThan(0); // the system-proxy path ran (main answered DIRECT)
    console.log(
      `[key proof] ${traffic.length} messages recorded (${traffic.filter((t) => t.text.includes(MARKER)).length} with the key, all add requests); ` +
        `${logs.length} log files; ${tables.length} tables searched; ${fake.history.length} provider requests, ${fake.history.filter((r) => r.keyAccepted).length} with the key`,
    );
  }, 60_000);
});
