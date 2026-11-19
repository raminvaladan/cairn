/**
 * SP1 item 21.5: the heavy-job queue (first come first served, one holder, a stopped waiter leaves the line, the ones
 * behind are told each new holder) and which commands are heavy.
 */
import { describe, expect, it } from "vitest";
import { HeavyQueue, isHeavyCommand, leftMs, type Holder } from "./heavy.js";

const job = (sessionId: string, command = "pnpm test", expectedMs?: number) => ({ sessionId, title: `Session ${sessionId}`, command, ...(expectedMs !== undefined ? { expectedMs } : {}) });

describe("the heavy-job queue", () => {
  it("lets one job run at a time, first come first served, and tells each waiter whom it waits for", async () => {
    let now = 1000;
    const q = new HeavyQueue(() => now);
    const order: string[] = [];
    const seen: Record<string, string[]> = { b: [], c: [] };
    const releaseA = await q.acquire(job("a", "pnpm test", 420_000), new AbortController().signal, () => undefined);
    expect(q.holder?.sessionId).toBe("a");
    const b = q.acquire(job("b"), new AbortController().signal, (h) => seen["b"]!.push(h.sessionId)).then((r) => (order.push("b"), r));
    const c = q.acquire(job("c"), new AbortController().signal, (h) => seen["c"]!.push(h.sessionId)).then((r) => (order.push("c"), r));
    expect(q.waiting).toBe(2);
    now = 61_000;
    expect(leftMs(q.holder!, now)).toBe(360_000);
    releaseA();
    const releaseB = await b;
    expect(q.holder?.sessionId).toBe("b");
    releaseB();
    releaseB(); // a second release does nothing
    (await c)();
    expect(order).toEqual(["b", "c"]);
    expect(seen).toEqual({ b: ["a"], c: ["a", "b"] });
    expect(q.holder).toBeUndefined();
  });

  it("a waiter that is stopped leaves the line and the next one runs", async () => {
    const q = new HeavyQueue();
    const releaseA = await q.acquire(job("a"), new AbortController().signal, () => undefined);
    const stop = new AbortController();
    const b = q.acquire(job("b"), stop.signal, () => undefined);
    const c = q.acquire(job("c"), new AbortController().signal, () => undefined);
    stop.abort();
    await expect(b).rejects.toThrow("stopped");
    expect(q.waiting).toBe(1);
    releaseA();
    (await c)();
    expect(q.holder).toBeUndefined();
  });

  it("knows no time left when the holder was never timed", () => {
    const h: Holder = { ...job("a"), startedAt: 0 };
    expect(leftMs(h, 5000)).toBeUndefined();
    expect(leftMs({ ...h, expectedMs: 3000 }, 5000)).toBe(0);
  });
});

describe("which commands are heavy", () => {
  it("test runs, builds and packaging, or anything known to take a minute here; not light commands", () => {
    for (const c of ["pnpm test", "npm run test", "pnpm run build", "yarn build", "npm run test:e2e", "pnpm package", "npx vitest run", "npx --no-install vitest related a.ts", "jest", "playwright test", "cargo test", "go build ./...", "dotnet test", "make", "tsc -b", "next build"]) expect(isHeavyCommand(c), c).toBe(true);
    for (const c of ["git status", "node -v", "pnpm lint", "npm run dev", "ls", "tsc --noEmit", "cat package.json", "pnpm install"]) expect(isHeavyCommand(c), c).toBe(false);
    expect(isHeavyCommand("node scripts/slow.js", { ms: 75_000, runs: 3, lastMs: [] })).toBe(true);
    expect(isHeavyCommand("node scripts/quick.js", { ms: 4_000, runs: 3, lastMs: [] })).toBe(false);
  });
});
