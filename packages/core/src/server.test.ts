import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createLogger, type Logger } from "@cairn/logging";
import { PROTOCOL_VERSION, type CoreToMain } from "@cairn/protocol";
import { createCoreServer } from "./server.js";
import { CORE_VERSION } from "./version.js";

function memoryLogger(): Logger & { lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const log = createLogger({ name: "core", src: "core", echo: (l) => lines.push(JSON.parse(l) as Record<string, unknown>) });
  return Object.assign(log, { lines });
}

function setup() {
  const sent: CoreToMain[] = [];
  const log = memoryLogger();
  const server = createCoreServer({ runtime: "node", send: (m) => sent.push(m), log });
  return { sent, log, server };
}

describe("core server (main→core boundary)", () => {
  it("answers a ping with its version and process id", async () => {
    const { sent, server } = setup();
    await server.handle({ v: PROTOCOL_VERSION, kind: "ping", id: "abc", sentAt: 1 });
    expect(sent).toEqual([
      { v: 1, kind: "pong", replyTo: "abc", sentAt: 1, core: { version: CORE_VERSION, pid: process.pid, runtime: "node", nodeVersion: process.versions.node } },
    ]);
  });

  it.each([
    ["a string", "ping"],
    ["null", null],
    ["a wrong version", { v: 2, kind: "ping", id: "abc", sentAt: 1 }],
    ["an unknown kind", { v: 1, kind: "shutdown", id: "abc" }],
    ["an extra key", { v: 1, kind: "ping", id: "abc", sentAt: 1, extra: true }],
    ["a wrong type", { v: 1, kind: "ping", id: "abc", sentAt: "1" }],
    ["a bad id", { v: 1, kind: "ping", id: "../../etc", sentAt: 1 }],
  ])("rejects and logs %s, never coerces it", async (_label, raw) => {
    const { sent, log, server } = setup();
    await server.handle(raw);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "error", code: "invalid_message" });
    expect(sent.some((m) => m.kind === "pong")).toBe(false);
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]).toMatchObject({ level: "warn", msg: "rejected invalid message", data: { boundary: "main→core" } });
  });

  it("names the request in its error reply only when the id itself is valid", async () => {
    const { sent, server } = setup();
    await server.handle({ v: 1, kind: "ping", id: "good_id", sentAt: "x" });
    await server.handle({ v: 1, kind: "ping", id: "bad id!", sentAt: "x" });
    expect(sent[0]).toMatchObject({ replyTo: "good_id" });
    expect(sent[1]).not.toHaveProperty("replyTo");
  });

  it("never logs the payload of a rejected message", async () => {
    const { log, server } = setup();
    await server.handle({ v: 1, kind: "ping", id: "a", sentAt: 1, apiKey: "sk-proj-FAKEfake0000FAKEfake1111FAKE" });
    expect(JSON.stringify(log.lines)).not.toContain("FAKEfake");
  });

  it("keeps CORE_VERSION equal to package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(CORE_VERSION).toBe(pkg.version);
  });
});
