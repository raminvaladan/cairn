/**
 * Network settings and the connection test (brief §7.2), against the local fake provider (7313), a local HTTP CONNECT
 * proxy and a local SOCKS5 proxy (7312), and a port where nothing listens (7311). Each failure on the brief's list
 * — name not resolved, connection refused, TLS, 401, 403 by region, 429, timeout — is produced for real and its words
 * checked; so are a proxy that is down and one that refuses the tunnel.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ApiFormat, ConnectionReport } from "@cairn/protocol";
import { adapterFor } from "./index.js";
import { FakeProvider } from "./fake/server.js";
import { HttpConnectProxy, Socks5Proxy } from "./fake/proxies.js";
import { testPassport } from "./fake/test-passport.js";
import { parseProxyRules, resolveRoute, testConnection } from "./network.js";
import { runChatToEnd } from "./runner.js";
import type { Route } from "./transport.js";

const KEY = "PLACEHOLDER.network.key.not.real";
const TIMEOUTS = { connectMs: 2_000, firstByteMs: 2_000, idleMs: 2_000, totalMs: 10_000 };
const fake = new FakeProvider({ script: {} });
const MODELS = [{ id: "model-a" }, { id: "model-b" }];
let proxy: HttpConnectProxy | Socks5Proxy | undefined;

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());
afterEach(async () => {
  await proxy?.stop();
  proxy = undefined;
});

function test(format: ApiFormat, baseUrl: string, route: Route = { kind: "direct" }, extra: { lookup?: LookupFunction; timeouts?: typeof TIMEOUTS; key?: string } = {}): Promise<ConnectionReport> {
  return testConnection({ adapter: adapterFor(format), endpoint: { baseUrl, apiKey: extra.key ?? KEY }, route, timeouts: extra.timeouts ?? TIMEOUTS, ...(extra.lookup ? { lookup: extra.lookup } : {}) });
}

describe.each(["anthropic", "openai"] as const)("connection test: %s", (format) => {
  it("direct: every step ok, the key checked by a real listing", async () => {
    fake.load({ acceptKeys: [KEY], models: MODELS });
    const r = await test(format, fake.baseUrl);
    expect(r.ok).toBe(true);
    expect(r.models).toBe(2);
    expect(r.steps.map((s) => s.step)).toEqual(["connect", "http", "models"]);
    expect(r.summary).toMatch(/the key works and can use 2 models/);
  });

  it("through a manual HTTP proxy (CONNECT tunnel)", async () => {
    fake.load({ acceptKeys: [KEY], models: MODELS });
    proxy = new HttpConnectProxy();
    await proxy.start(7312);
    const r = await test(format, fake.baseUrl, { kind: "http", host: "127.0.0.1", port: 7312 });
    expect(r.ok).toBe(true);
    expect(r.steps[0]?.step).toBe("proxy");
    expect(proxy.log.targets).toEqual(["127.0.0.1:7313"]);
  });

  it("through a manual SOCKS5 proxy, and a streamed chat through it too", async () => {
    fake.load({ acceptKeys: [KEY], models: MODELS, turns: [{ reply: { kind: "text", text: "through the tunnel" } }] });
    proxy = new Socks5Proxy();
    await proxy.start(7312);
    const route: Route = { kind: "socks5", host: "127.0.0.1", port: 7312 };
    expect((await test(format, fake.baseUrl, route)).ok).toBe(true);
    const chat = await runChatToEnd({
      adapter: adapterFor(format),
      endpoint: { baseUrl: fake.baseUrl, apiKey: KEY },
      passport: testPassport(format),
      request: { model: "fake-model", system: [], tools: [], messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], maxOutputTokens: 64 },
      route,
      timeouts: TIMEOUTS,
    });
    expect(chat.type === "done" && chat.result.message.content).toEqual([{ type: "text", text: "through the tunnel" }]);
    expect(proxy.log.targets).toEqual(["127.0.0.1:7313", "127.0.0.1:7313"]);
  });

  it("the system proxy: Chromium's rule list routes through the proxy it names", async () => {
    fake.load({ acceptKeys: [KEY], models: MODELS });
    proxy = new HttpConnectProxy();
    await proxy.start(7312);
    const route = await resolveRoute(fake.baseUrl, { mode: "system" }, async () => parseProxyRules("PROXY 127.0.0.1:7312; DIRECT"));
    expect((await test(format, fake.baseUrl, route)).ok).toBe(true);
    expect(proxy.log.targets).toEqual(["127.0.0.1:7313"]);
  });
});

describe("connection test: each failure in plain words (§7.2)", () => {
  const cases: [string, () => Promise<ConnectionReport>, RegExp, string][] = [
    [
      "name not resolved",
      () =>
        test("openai", "https://provider.invalid/v1", { kind: "direct" }, {
          lookup: ((_h: string, _o: unknown, cb: (e: NodeJS.ErrnoException | null) => void) => cb(Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }))) as unknown as LookupFunction,
        }),
      /provider\.invalid could not be resolved \(DNS\)/,
      "dns",
    ],
    ["connection refused", () => test("openai", "http://127.0.0.1:7311/v1"), /refused: nothing is listening there/, "connect"],
    ["TLS", () => test("openai", "https://127.0.0.1:7313/v1"), /secure \(TLS\) connection/, "tls"],
  ];
  it.each(cases)("%s", async (_label, run, words, step) => {
    fake.load({ models: MODELS });
    const r = await run();
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(words);
    expect(r.steps.at(-1)).toMatchObject({ step, ok: false });
    expect(r.failure?.kind).toBe("network");
  });

  it.each(["anthropic", "openai"] as const)("%s: 401, 403 by region, 429 and a timeout", async (format) => {
    fake.load({ acceptKeys: ["PLACEHOLDER.another.key"], models: MODELS });
    const wrong = await test(format, fake.baseUrl);
    expect(wrong.summary).toMatch(/did not accept the key \(401\)/);
    expect(wrong.failure?.kind).toBe("auth");

    fake.load({ modelsError: "region", models: MODELS });
    const region = await test(format, fake.baseUrl);
    expect(region.summary).toMatch(/refused the request \(403\).*regions/);

    fake.load({ modelsError: "rate_limited", models: MODELS });
    expect((await test(format, fake.baseUrl)).summary).toMatch(/too many requests" \(429\)/);

    fake.load({ modelsDelayMs: 1_500, models: MODELS });
    const slow = await test(format, fake.baseUrl, { kind: "direct" }, { timeouts: { ...TIMEOUTS, firstByteMs: 300 } });
    expect(slow.failure).toMatchObject({ kind: "timeout", code: "first_byte" });
    expect(slow.summary).toMatch(/did not start answering within 0\.3 s.*a proxy may help/);
  });

  it("a proxy that is down, and proxies that refuse the tunnel", async () => {
    fake.load({ models: MODELS });
    const down = await test("openai", fake.baseUrl, { kind: "http", host: "127.0.0.1", port: 7311 });
    expect(down.summary).toMatch(/proxy at 127\.0\.0\.1:7311 could not be reached \(connection refused\)/);
    expect(down.steps.at(-1)).toMatchObject({ step: "proxy", ok: false });

    proxy = new HttpConnectProxy();
    proxy.refuse = true;
    await proxy.start(7312);
    expect((await test("openai", fake.baseUrl, { kind: "http", host: "127.0.0.1", port: 7312 })).summary).toMatch(/would not open a tunnel to 127\.0\.0\.1 \(it answered 403\)/);
    await proxy.stop();

    proxy = new Socks5Proxy();
    proxy.refuse = true;
    await proxy.start(7312);
    expect((await test("openai", fake.baseUrl, { kind: "socks5", host: "127.0.0.1", port: 7312 })).summary).toMatch(/SOCKS5 proxy .* could not reach 127\.0\.0\.1: connection not allowed by its rules/);
  });
});

/**
 * HTTPS, the real providers' only scheme, directly and through both tunnels. The certificate is made for this run
 * with the `openssl` that ships with Git for Windows (none is committed: no key material in the repository); the
 * client trusts exactly that certificate (`ca`), verification on. Skipped, saying so, where there is no openssl.
 */
const OPENSSL = ["C:/Program Files/Git/usr/bin/openssl.exe", "/usr/bin/openssl"].find((p) => existsSync(p));
describe.skipIf(!OPENSSL)("TLS directly and through tunnels (HTTPS fake provider on 7311)", () => {
  const tls = { key: "", cert: "" };
  const secure = new FakeProvider({ script: {} });
  let dir = "";
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "cairn-tls-"));
    execFileSync(OPENSSL as string, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
    tls.key = readFileSync(join(dir, "k.pem"), "utf8");
    tls.cert = readFileSync(join(dir, "c.pem"), "utf8");
    rmSync(dir, { recursive: true, force: true }); // the key lives in memory for this run only
    await secure.start(7311, "127.0.0.1", tls);
  });
  afterAll(() => secure.stop());

  const routes: [string, () => Promise<Route>][] = [
    ["directly", async () => ({ kind: "direct" })],
    ["through the HTTP CONNECT proxy", async () => {
      proxy = new HttpConnectProxy();
      await proxy.start(7312);
      return { kind: "http", host: "127.0.0.1", port: 7312 };
    }],
    ["through the SOCKS5 proxy", async () => {
      proxy = new Socks5Proxy();
      await proxy.start(7312);
      return { kind: "socks5", host: "127.0.0.1", port: 7312 };
    }],
  ];
  it.each(routes)("%s: the connection test passes its TLS step and a streamed chat completes", async (_label, makeRoute) => {
    const route = await makeRoute();
    secure.load({ acceptKeys: [KEY], models: MODELS, turns: [{ reply: { kind: "text", text: "secure all the way" } }] });
    const report = await testConnection({ adapter: adapterFor("anthropic"), endpoint: { baseUrl: secure.baseUrl, apiKey: KEY }, route, timeouts: TIMEOUTS, ca: tls.cert });
    expect(report.failure?.code ?? "ok", report.summary).toBe("ok");
    expect(report.steps.some((s) => s.step === "tls" && s.ok)).toBe(true);
    const chat = await runChatToEnd({
      adapter: adapterFor("anthropic"),
      endpoint: { baseUrl: secure.baseUrl, apiKey: KEY },
      passport: testPassport("anthropic"),
      request: { model: "fake-model", system: [], tools: [], messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], maxOutputTokens: 64 },
      route,
      timeouts: TIMEOUTS,
      ca: tls.cert,
    });
    expect(chat.type === "done" && chat.result.message.content).toEqual([{ type: "text", text: "secure all the way" }]);
    if (route.kind !== "direct") expect(proxy?.log.targets).toEqual(["127.0.0.1:7311", "127.0.0.1:7311"]);
  });

  it("an untrusted certificate fails at the TLS step in plain words", async () => {
    secure.load({ acceptKeys: [KEY], models: MODELS });
    const report = await testConnection({ adapter: adapterFor("openai"), endpoint: { baseUrl: secure.baseUrl, apiKey: KEY }, route: { kind: "direct" }, timeouts: TIMEOUTS });
    expect(report.ok).toBe(false);
    expect(report.summary).toMatch(/secure \(TLS\) connection to 127\.0\.0\.1 could not be made/);
    expect(report.steps.at(-1)).toMatchObject({ step: "tls", ok: false });
  });
});
