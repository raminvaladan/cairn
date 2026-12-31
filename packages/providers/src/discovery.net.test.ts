/** Adding a key (brief §4.3) and the capability probe (brief §4.2), against the fake provider on 7313. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adapterFor } from "./index.js";
import * as network from "./network.js";
import { Catalog, conservativePassport } from "./catalog.js";
import { RECOMMEND_ALL, discoverModels, probeCapabilities } from "./discovery.js";
import { FakeProvider } from "./fake/server.js";

const KEY = "PLACEHOLDER.discovery.key.not.real";
const TIMEOUTS = { connectMs: 2_000, firstByteMs: 3_000, idleMs: 3_000, totalMs: 10_000 };
const fake = new FakeProvider({ script: {} });
beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());

describe("discovery", () => {
  it("validates the key, lists the models, joins the catalog, and recommends adding all", async () => {
    fake.load({ acceptKeys: [KEY], models: [{ id: "local-small" }, { id: "claude-haiku-5-5" }, { id: "claude-opus-5-5" }, { id: "claude-opus-5-5" }] });
    const d = await discoverModels({ adapter: adapterFor("anthropic"), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, route: { kind: "direct" }, timeouts: TIMEOUTS, catalog: Catalog.bundled(), provider: "anthropic" });
    expect(d.report.ok).toBe(true);
    expect(d.models.map((m) => [m.passport.modelKey, m.inCatalog, m.passport.source])).toEqual([
      ["claude-haiku-5-5", true, "catalog"],
      ["claude-opus-5-5", true, "catalog"],
      ["local-small", false, "conservative"],
    ]);
    expect(d.models[0]?.passport.prices).not.toBeNull();
    expect(d.recommendation).toBe(RECOMMEND_ALL);
  });

  it("discovers only chat models on Sarvam without inferring access from the listing", async () => {
    const ids = ["clef", "sarvam-prism", "embeddinggemma-2", "deepseekv4-pro", "kimi-k3.1-pro", "gemma4", "glm5.3", "new-chat"];
    fake.load({ acceptKeys: [KEY], models: ids.map(id => ({ id })) });
    const connection = vi.spyOn(network, "testConnection").mockResolvedValue({ ok: true, steps: [], summary: "Fixture" });
    try {
      const adapter = adapterFor("openai");
      const d = await discoverModels({
        adapter: { ...adapter, modelsRequest: () => adapter.modelsRequest({ baseUrl: fake.baseUrl, apiKey: KEY }) },
        endpoint: { baseUrl: "https://api.sarvam.ai/v2", apiKey: KEY },
        route: { kind: "direct" }, timeouts: TIMEOUTS, catalog: Catalog.bundled(), provider: "custom",
      });
      expect(d.report.models).toBe(5);
      const models = new Map(d.models.map(m => [m.passport.modelKey, m.passport]));
      expect([...models.keys()].sort()).toEqual(ids.slice(3).sort());
      expect(models.get("gemma4")).toMatchObject({ thinking: "effort", tools: { supported: "yes" } });
      expect(models.get("deepseekv4-pro")?.tools.supported).toBe("unknown");
      expect(models.get("new-chat")?.wire?.maxTokensField).toBe("max_tokens");
    } finally {
      connection.mockRestore();
    }
  });

  it("a wrong key discovers nothing and says why", async () => {
    fake.load({ acceptKeys: ["PLACEHOLDER.other"], models: [{ id: "a" }] });
    const d = await discoverModels({ adapter: adapterFor("openai"), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, route: { kind: "direct" }, timeouts: TIMEOUTS, catalog: Catalog.bundled(), provider: "custom" });
    expect(d.report.ok).toBe(false);
    expect(d.report.failure?.kind).toBe("auth");
    expect(d.models).toEqual([]);
  });
});

describe.each(["anthropic", "openai"] as const)("capability probe: %s", (format) => {
  const passport = conservativePassport("custom", format, { id: "mystery-model" });
  const probe = () =>
    probeCapabilities({ adapter: adapterFor(format), endpoint: { baseUrl: fake.baseUrl, apiKey: KEY }, passport, route: { kind: "direct" }, timeouts: TIMEOUTS, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, maxRetryAfterMs: 1 } });

  it("a well-formed tool call: tools yes", async () => {
    fake.load({ turns: [{ reply: { kind: "tool_calls", calls: [{ name: "cairn_probe", arguments: '{"word":"cairn"}' }] } }] });
    const out = await probe();
    expect(out.passport).toMatchObject({ source: "probed", tools: { supported: "yes" } });
    // The probe sent exactly one small request with the probe tool.
    const body = fake.requests.at(-1)?.body ?? "";
    expect(body).toContain("cairn_probe");
  });
  it("an answer in words: tools no, with the reason as a quirk", async () => {
    fake.load({ turns: [{ reply: { kind: "text", text: "I would call it, but here is the word: cairn" } }] });
    const out = await probe();
    expect(out.passport.tools.supported).toBe("no");
    expect(out.passport.quirks.at(-1)).toMatch(/in words/);
  });
  it("malformed arguments: tools no", async () => {
    fake.load({ turns: [{ reply: { kind: "tool_calls", calls: [{ name: "cairn_probe", arguments: '{"word":' }] } }] });
    expect((await probe()).passport.tools.supported).toBe("no");
  });
  it("a failed request leaves the passport as it was", async () => {
    fake.load({ turns: [{ reply: { kind: "error", error: "server" } }] });
    const out = await probe();
    expect(out.passport).toEqual(passport);
    expect(out.finding).toMatch(/could not run/);
  });
});
