/**
 * `fetch_url` against a local HTTP server on an allowed test port (7311), never the internet (build-rules). Proves the
 * happy path, bounded redirects, the size cap, and that a loopback address is refused unless the person allowed it.
 */
import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchUrlTool } from "./fetch-url.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

const PORT = 7311;
const BASE = `http://127.0.0.1:${PORT}`;
let server: Server;

beforeAll(
  () =>
    new Promise<void>((resolve) => {
      server = createServer((req, res) => {
        if (req.url === "/page") {
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<html><body><h1>Hello</h1><p>world</p><script>bad()</script></body></html>");
        } else if (req.url === "/redirect") {
          res.writeHead(302, { location: "/page" });
          res.end();
        } else if (req.url === "/loop") {
          res.writeHead(302, { location: "/loop" });
          res.end();
        } else if (req.url === "/big") {
          res.writeHead(200, { "content-type": "text/plain" });
          res.end("x".repeat(5_000_000));
        } else {
          res.writeHead(404);
          res.end("not found");
        }
      });
      server.listen(PORT, "127.0.0.1", () => resolve());
    }),
);
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const ctx = (allow: boolean) => toolCtx(makeServices(["."], { allowPrivateNetwork: allow }));

describe("fetch_url (networked, local only)", () => {
  it("fetches a page and returns reduced text when loopback is allowed", async () => {
    const out = (await fetchUrlTool.run({ url: `${BASE}/page` }, ctx(true))) as { ok: boolean; output: string };
    expect(out.ok).toBe(true);
    expect(out.output).toContain("Hello");
    expect(out.output).toContain("world");
    expect(out.output).not.toContain("bad()");
  });

  it("follows a redirect", async () => {
    const out = (await fetchUrlTool.run({ url: `${BASE}/redirect` }, ctx(true))) as { output: string };
    expect(out.output).toContain("Hello");
  });

  it("stops a redirect loop", async () => {
    const out = (await fetchUrlTool.run({ url: `${BASE}/loop` }, ctx(true))) as { ok: boolean; output: string };
    expect(out.ok).toBe(false);
    expect(out.output).toMatch(/redirect/i);
  });

  it("caps a large body", async () => {
    const out = (await fetchUrlTool.run({ url: `${BASE}/big` }, ctx(true))) as { output: string };
    expect(out.output).toContain("not shown");
  });

  it("refuses loopback unless allowed", async () => {
    const out = (await fetchUrlTool.run({ url: `${BASE}/page` }, ctx(false))) as { ok: boolean; output: string };
    expect(out.ok).toBe(false);
    expect(out.output).toMatch(/private or loopback/i);
  });
});
