/**
 * The core's provider service with a real database and the fake provider (7313): adding a key stores it encrypted and
 * the account without it; every request records tokens and cost in the usage table and as an event; totals per
 * session and per model are queryable; an estimate is labelled; an unknown price is not zero.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "@cairn/logging";
import { PROTOCOL_VERSION, type CoreToMain } from "@cairn/protocol";
import { FakeProvider } from "@cairn/providers/fake";
import { createCoreServer } from "./server.js";
import { UNPRICED } from "./providers.js";

const KEY = "PLACEHOLDER.core.key.not.real";
const fake = new FakeProvider({ script: {} });
let dir = "";
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cairn-core-providers-"));
  await fake.start(7313);
});
const open: { close(): void }[] = [];
afterAll(async () => {
  await fake.stop();
  for (const s of open) s.close();
  rmSync(dir, { recursive: true, force: true });
});

function core(withKey = true) {
  const sent: CoreToMain[] = [];
  const server = createCoreServer({ runtime: "node", send: (m) => sent.push(m), log: createLogger({ name: "core", src: "core", echo: () => {} }), systemProxy: async () => ({ kind: "direct" }) });
  open.push(server);
  const ready = withKey ? server.handle({ v: PROTOCOL_VERSION, kind: "secure.unlock", id: "u1", keyHex: randomBytes(32).toString("hex") }) : Promise.resolve();
  return { server, sent, ready };
}

describe("provider service", () => {
  it("discovers, probes and routes personal model IDs with arbitrary labels", async () => {
    const modelKeys = ["synthetic/demo-uncensored", "synthetic/demo-abliterated"];
    const prompt = "Name a primary color.";
    const modelDir = mkdtempSync(join(dir, "labeled-"));
    fake.load({
      acceptKeys: [KEY],
      models: modelKeys.map((id) => ({ id })),
      turns: modelKeys.flatMap(() => [
        { reply: { kind: "tool_calls" as const, calls: [{ name: "cairn_probe", arguments: '{"word":"cairn"}' }] } },
        { reply: { kind: "text" as const, text: "Blue." } },
      ]),
    });
    const { server, sent, ready } = core();
    try {
      await ready;
      await server.handle({ v: 1, kind: "providers.add", id: "labeled", dir: modelDir, input: { provider: "custom", format: "openai", label: "Local", baseUrl: fake.baseUrl, apiKey: KEY } });
      const added = sent.at(-1);
      if (added?.kind !== "providers.add.result" || !added.outcome.ok) throw new Error("The custom account was not added.");
      const { account } = added.outcome;
      expect(account.models.map((model) => model.modelKey).sort()).toEqual([...modelKeys].sort());
      expect(account.models.every((model) => !model.enabled)).toBe(true);
      await server.handle({ v: 1, kind: "providers.models.set", id: "enable-labeled", dir: modelDir, accountId: account.id, modelKeys });

      const service = server.providers(modelDir);
      for (const modelKey of modelKeys) {
        expect(service.modelFor(account.id, modelKey).enabled).toBe(true);
        const probe = await service.probe(account.id, modelKey);
        expect(probe.passport.tools.supported).toBe("yes");
        expect(JSON.parse(fake.requests.at(-1)!.body)).toMatchObject({ model: modelKey });

        const messages = [{ role: "user" as const, content: [{ type: "text" as const, text: prompt }] }];
        const events = [];
        for await (const event of service.chat({ accountId: account.id, modelKey, request: { system: [], tools: [], messages, maxOutputTokens: 64 } })) {
          events.push(event);
        }
        expect(events.at(-1)).toMatchObject({ type: "done", result: { message: { content: [{ type: "text", text: "Blue." }] } } });
        expect(JSON.parse(fake.requests.at(-1)!.body)).toMatchObject({ model: modelKey, messages: [{ role: "user", content: prompt }] });
      }
    } finally {
      server.close();
    }
  });

  it("refreshes stored model contexts through the account list and connection test", async () => {
    const modelDir = mkdtempSync(join(dir, "contexts-"));
    fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "missing" }, { id: "declared", listing: { context_length: 123_456 } }] });
    const { server, sent, ready } = core();
    try {
      await ready;
      await server.handle({ v: 1, kind: "providers.add", id: "context-add", dir: modelDir, input: { provider: "custom", format: "openai", label: "Local", baseUrl: fake.baseUrl, apiKey: KEY } });
      const added = sent.at(-1);
      if (added?.kind !== "providers.add.result" || !added.outcome.ok) throw new Error("The custom account was not added.");
      const { account } = added.outcome;
      const service = server.providers(modelDir);
      const declared = account.models.find((model) => model.modelKey === "declared")!;
      const missing = service.modelFor(account.id, "missing");
      expect(missing.passport).toMatchObject({ contextWindow: 1_000_000, contextWindowSource: "default" });
      service.setModels(account.id, ["declared"]);
      fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "missing" }, { id: "declared", listing: { contextWindow: "2M" } }] });
      await server.handle({ v: 1, kind: "providers.list", id: "context-list", dir: modelDir });
      expect(sent.at(-1)).toMatchObject({ kind: "providers.list.result", accounts: [{ models: expect.arrayContaining([
        expect.objectContaining({ id: declared.id, enabled: true, contextWindow: 2_000_000, contextWindowSource: "provider" }),
      ]) }] });

      fake.load({ dialect: "router", acceptKeys: [KEY], models: [{ id: "missing", listing: { contextWindow: "128K" } }, { id: "declared" }] });
      expect((await service.test(account.id)).ok).toBe(true);
      expect(service.modelFor(account.id, "missing").passport).toMatchObject({ contextWindow: 128_000, contextWindowSource: "provider" });
      expect(service.modelFor(account.id, "declared").passport.contextWindow).toBe(2_000_000);
    } finally {
      server.close();
    }
  });

  it("refuses to store a key before secure storage is unlocked, in plain words", async () => {
    fake.load({ acceptKeys: [KEY], models: [{ id: "m1" }] });
    const { server, sent } = core(false);
    await server.handle({ v: 1, kind: "providers.add", id: "a1", dir, input: { provider: "custom", format: "openai", label: "Local", baseUrl: fake.baseUrl, apiKey: KEY } });
    expect(sent.at(-1)).toMatchObject({ kind: "error", replyTo: "a1", message: expect.stringMatching(/Secure storage is not available/) });
    server.close();
  });

  it("adds a key, ticks models, records usage and cost per request, and sums them per session and model", async () => {
    fake.load({
      acceptKeys: [KEY],
      models: [{ id: "claude-haiku-5-5" }, { id: "local-small" }],
      turns: [
        { reply: { kind: "text", text: "Answer one." } },
        // A drop then a restart: two attempts, both with usage (the cut one estimated).
        { reply: { kind: "text", text: "Answer two is longer than one." }, delivery: { dropAfterEvents: 5 } },
        { reply: { kind: "text", text: "Answer two is longer than one." } },
      ],
    });
    const { server, sent, ready } = core();
    await ready;
    await server.handle({ v: 1, kind: "providers.add", id: "a2", dir, input: { provider: "anthropic", format: "anthropic", label: "Mine", baseUrl: fake.baseUrl, apiKey: KEY } });
    const added = sent.at(-1);
    expect(added?.kind).toBe("providers.add.result");
    if (added?.kind !== "providers.add.result" || !added.outcome.ok) throw new Error("not added");
    const account = added.outcome.account;
    expect(account).toMatchObject({ hasKey: true, format: "anthropic" });
    expect(account.models.map((m) => [m.modelKey, m.inCatalog, m.enabled])).toEqual([
      ["claude-haiku-5-5", true, false],
      ["local-small", false, false],
    ]);
    await server.handle({ v: 1, kind: "providers.models.set", id: "s1", dir, accountId: account.id, modelKeys: ["claude-haiku-5-5", "local-small"] });

    const service = server.providers(dir);
    const { repos } = (service as unknown as { o: { opened: import("@cairn/db").OpenedDatabase } }).o.opened;
    const session = repos.sessions.create({ title: "t", mode: "manual", modelId: "claude-haiku-5-5" });
    const request = { system: [{ text: "Be brief.", layer: "stable" as const }], tools: [], messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "Hi" }] }], maxOutputTokens: 64 };
    for (let i = 0; i < 2; i++) {
      for await (const e of service.chat({ accountId: account.id, modelKey: "claude-haiku-5-5", request, sessionId: session.id })) void e;
    }
    // An unknown model: its cost is unknown, never zero dollars.
    fake.load({ acceptKeys: [KEY], turns: [{ reply: { kind: "text", text: "From the local model." } }] });
    for await (const e of service.chat({ accountId: account.id, modelKey: "local-small", request, sessionId: session.id })) void e;

    const rows = repos.usage.bySession(session.id);
    expect(rows).toHaveLength(4); // one, the cut attempt, the retry, the local model
    expect(rows.map((r) => r.estimated)).toEqual([false, true, false, false]);
    expect(rows.slice(0, 3).every((r) => r.currency === "USD" && r.cost > 0)).toBe(true);
    expect(rows[3]).toMatchObject({ currency: UNPRICED, cost: 0 });
    const events = (service as unknown as { o: { opened: import("@cairn/db").OpenedDatabase } }).o.opened.events.read(session.id).filter((e) => e.type === "usage.recorded");
    expect(events).toHaveLength(4);
    const totals = repos.usage.totalsByModel({ sessionId: session.id });
    expect(totals.map((t) => [t.currency, t.requests, t.estimatedRequests])).toEqual(
      expect.arrayContaining([
        ["USD", 3, 1],
        [UNPRICED, 1, 0],
      ]),
    );
    const usd = totals.find((t) => t.currency === "USD");
    expect(usd?.cost).toBeCloseTo(rows.slice(0, 3).reduce((n, r) => n + r.cost, 0), 9);
    // This month, by model: the same rows fall in a window that holds now, none in one that ended yesterday.
    const now = new Date();
    expect(repos.usage.totalsByModel({ since: new Date(now.getFullYear(), now.getMonth(), 1).toISOString() }).reduce((n, t) => n + t.requests, 0)).toBe(4);
    expect(repos.usage.totalsByModel({ until: new Date(Date.now() - 86_400_000).toISOString() })).toEqual([]);
    server.close();
  });

  it("network settings persist across a restart of the core", async () => {
    const first = core();
    await first.ready;
    const settings = { proxy: { mode: "manual" as const, scheme: "socks5" as const, host: "127.0.0.1", port: 10808 }, timeouts: { connectMs: 9_000, firstByteMs: 90_000, idleMs: 45_000, totalMs: 600_000 }, maxAttempts: 3 };
    await first.server.handle({ v: 1, kind: "settings.network.set", id: "n1", dir, settings });
    first.server.close();
    const second = core();
    await second.server.handle({ v: 1, kind: "settings.network.get", id: "n2", dir });
    expect(second.sent.at(-1)).toEqual({ v: 1, kind: "settings.network.result", replyTo: "n2", settings });
    second.server.close();
  });

  it("upgrades the saved legacy default while preserving proxy and timeouts", async () => {
    const { server, sent, ready } = core();
    await ready;
    const legacy = {
      proxy: { mode: "manual" as const, scheme: "socks5" as const, host: "127.0.0.1", port: 10808 },
      timeouts: { connectMs: 9_000, firstByteMs: 90_000, idleMs: 45_000, totalMs: 600_000 },
      maxAttempts: 4,
    };
    await server.handle({ v: 1, kind: "settings.network.set", id: "legacy-network", dir, settings: legacy });
    await server.handle({ v: 1, kind: "settings.network.get", id: "migrated-network", dir });
    expect(sent.at(-1)).toEqual({
      v: 1,
      kind: "settings.network.result",
      replyTo: "migrated-network",
      settings: { ...legacy, maxAttempts: 12 },
    });
    server.close();
  });
});
