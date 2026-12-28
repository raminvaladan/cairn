import { describe, expect, it } from "vitest";
import type { HostedCatalog } from "@cairn/protocol";
import type { UpForkResponse } from "./http.js";
import { UpForkModels } from "./models.js";

const version = "a".repeat(64);
const model = { id: "fixture/one", provider: "Synthetic provider", label: "Fixture One", description: "Test only", tier: "standard" as const, capabilities: ["text", "tools"], contextWindow: 32000, maxOutput: 4096, supportsCache: false, tags: [], icon: null, modelVersion: 2 };
const first: HostedCatalog = { schemaVersion: 1, version, refreshSeconds: 60, maxStaleSeconds: 300, plan: "test", enabled: true, executionEnabled: false, models: [model] };

function fixture() {
  let time = 10_000;
  let status = 200;
  let body: unknown = first;
  let etag = `"${version}"`;
  let disconnected = false;
  let unsupported = false;
  const requests: Record<string, string>[] = [];
  const auth = { signedIn: true, accessToken: async () => "test-only-token", afterUnauthorized: async () => undefined };
  const service = new UpForkModels({ auth, baseUrl: "http://127.0.0.1:12345", unsupported: () => unsupported, now: () => time, http: {
    async request(url, init): Promise<UpForkResponse> {
      expect(url).toBe("http://127.0.0.1:12345/api/cairn/v1/models?schemaVersion=1");
      requests.push(init?.headers ?? {});
      if (disconnected) throw new Error("offline");
      return { status, headers: { etag }, text: async () => JSON.stringify(body), json: async () => body };
    },
  } });
  return { auth, service, requests, advance: (ms: number) => { time += ms; }, respond: (s: number, b?: unknown, e = etag) => { status = s; body = b; etag = e; }, offline: (v: boolean) => { disconnected = v; }, downgrade: () => { unsupported = true; } };
}

describe("UpFork subscription catalog", () => {
  it("removes account details offline and expires a paid plan before the cache deadline", async () => {
    const f = fixture();
    const account = { cairn: { name: "Plus", kind: "managed", endsAt: new Date(Date.now() + 120000).toISOString(), usage: [], caps: [] }, studio: null };
    f.respond(200, { ...first, account });
    expect((await f.service.read()).catalog?.account?.cairn.name).toBe("Plus");
    f.offline(true);
    expect((await f.service.read(true)).catalog?.account).toBeUndefined();
    f.offline(false);
    f.respond(200, { ...first, account: { ...account, cairn: { ...account.cairn, endsAt: "2020-01-01T00:00:00Z" } } });
    expect(await f.service.read(true)).toEqual({ status: "stale" });
    f.service.reset();
    expect(f.service.view()).toEqual({ status: "unavailable" });
  });

  it("revalidates with authenticated ETags, reconciles removal, and refuses older protocol/execution flags", async () => {
    const f = fixture();
    expect(await f.service.read()).toEqual({ status: "current", catalog: first, validForMs: 300_000 });
    expect(f.requests[0]?.["authorization"]).toBe("Bearer test-only-token");
    f.respond(304);
    f.advance(60_000);
    expect((await f.service.read()).catalog?.models).toEqual([model]);
    expect(f.requests[1]?.["if-none-match"]).toBe(`"${version}"`);
    const updated = { ...first, version: "b".repeat(64), models: [] };
    f.respond(200, updated, `"${updated.version}"`);
    expect((await f.service.read(true)).catalog?.models).toEqual([]);
    f.respond(200, { ...updated, executionEnabled: true });
    expect(await f.service.read(true)).toEqual({ status: "unsupported" });
    f.respond(404);
    expect(await f.service.read(true)).toEqual({ status: "unsupported" });
  });

  it("expires the bounded preview offline, discards it on denial and sign-out, and refuses downgraded apps", async () => {
    const f = fixture();
    await f.service.read();
    f.offline(true);
    f.advance(60_000);
    expect(await f.service.read()).toEqual({ status: "offline", catalog: first, validForMs: 240_000 });
    f.advance(241_000);
    expect(await f.service.read()).toEqual({ status: "stale" });
    f.offline(false);
    f.respond(200, first);
    expect((await f.service.read(true)).catalog?.models).toEqual([model]);
    f.respond(403);
    expect(await f.service.read(true)).toEqual({ status: "unavailable" });
    f.auth.signedIn = false;
    expect(await f.service.read()).toEqual({ status: "signed_out" });
    f.auth.signedIn = true;
    f.respond(304);
    expect(await f.service.read(true)).toEqual({ status: "unsupported" });
    f.downgrade();
    expect(await f.service.read(true)).toEqual({ status: "unsupported" });
  });

  it("does not return an in-flight response from a previous sign-in", async () => {
    const auth = { signedIn: true, accessToken: async () => "test-token", afterUnauthorized: async () => undefined };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const service = new UpForkModels({ auth, baseUrl: "http://localhost", unsupported: () => false, http: {
      async request() { await gate; return { status: 200, headers: { etag: `"${version}"` }, text: async () => JSON.stringify(first), json: async () => first }; },
    } });
    const old = service.read();
    await Promise.resolve();
    service.reset();
    auth.signedIn = false;
    release();
    expect(await old).toEqual({ status: "signed_out" });
  });
});
