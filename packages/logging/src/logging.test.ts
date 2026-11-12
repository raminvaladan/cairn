import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REDACTED, createLogger, redact, redactString } from "./index.js";

// Obvious fakes, shaped like real credentials. None of these is or was ever a real key.
const FAKE = {
  openai: "sk-proj-FAKEfake0000FAKEfake1111FAKEfake2222",
  anthropic: "sk-ant-api03-FAKE0000fake1111FAKE2222fake3333",
  github: "ghp_FAKE0000fake1111FAKE2222fake3333FA",
  aws: "AKIAFAKE0000FAKE0000",
  jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.FAKEsignatureFAKE0000",
  generic: "Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0LmNbVc",
};

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-log-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("redactString", () => {
  it.each(Object.entries(FAKE))("removes a %s-shaped value", (_name, secret) => {
    const out = redactString(`calling with ${secret} now`);
    expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
  });

  it("keeps the scheme word of an Authorization value and the name of a query secret", () => {
    expect(redactString("Authorization: Bearer abcdefgh12345678")).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(redactString("https://x.test/v1?key=abc123def456&page=2")).toBe(`https://x.test/v1?key=${REDACTED}&page=2`);
  });

  it("leaves ordinary text, paths and hex hashes alone", () => {
    const text = "Opened C:\\Users\\dev\\project in 41 ms; sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    expect(redactString(text)).toBe(text);
  });
});

describe("redact", () => {
  it("replaces fields named like secrets whatever their value, at any depth", () => {
    const out = redact({ apiKey: "short", nested: { password: "x", headers: { authorization: "y", cookie: "z" } }, ok: 1 });
    expect(out).toEqual({ apiKey: REDACTED, nested: { password: REDACTED, headers: { authorization: REDACTED, cookie: REDACTED } }, ok: 1 });
  });

  it("survives cycles and errors", () => {
    const a: Record<string, unknown> = { name: "a" };
    a["self"] = a;
    expect(redact(a)).toEqual({ name: "a", self: "[cycle]" });
    const e = redact(new Error(`failed with ${FAKE.openai}`)) as { message: string };
    expect(e.message).not.toContain(FAKE.openai);
  });
});

describe("createLogger", () => {
  it("never writes an API-key-shaped marker to the log file, in the message or in data", () => {
    const dir = tempDir();
    const log = createLogger({ dir, name: "main", src: "test" });
    const marker = "sk-ant-api03-CAIRNMARKER0000fake1111MARKER";
    log.info(`provider said ${marker}`);
    log.warn("request", { headers: { "x-api-key": marker }, body: `{"key":"${marker}"}`, list: [marker] });
    log.error("failed", { error: new Error(`401 for ${marker}`) });
    const text = readFileSync(join(dir, "main.log"), "utf8");
    expect(text.split("\n").filter(Boolean)).toHaveLength(3);
    expect(text).not.toContain(marker);
    expect(text).not.toContain("CAIRNMARKER");
    expect(text).toContain(REDACTED);
  });

  it("writes one JSON object per line with level, source and pid", () => {
    const dir = tempDir();
    createLogger({ dir, name: "core", src: "core" }).info("hello", { n: 1 });
    const record = JSON.parse(readFileSync(join(dir, "core.log"), "utf8").trim()) as Record<string, unknown>;
    expect(record).toMatchObject({ level: "info", src: "core", msg: "hello", pid: process.pid, data: { n: 1 } });
  });

  it("rotates by size and keeps a bounded number of files", () => {
    const dir = tempDir();
    const log = createLogger({ dir, name: "main", src: "test", maxBytes: 2_000, keep: 2 });
    for (let i = 0; i < 200; i++) log.info(`line ${i} ${"x".repeat(50)}`);
    const files = readdirSync(dir).sort();
    expect(files).toEqual(["main.1.log", "main.2.log", "main.log"]);
    for (const f of files) expect(readFileSync(join(dir, f)).length).toBeLessThanOrEqual(2_000);
    expect(readFileSync(join(dir, "main.log"), "utf8")).toContain("line 199");
  });
});
