/**
 * SP1 item 21.1: Cairn's memory of how long each command took in each project. The store (sealed, per project, last
 * 20 kept, a secret-looking command never stored), the words, the limit it sets, and run_command telling the model
 * the expected time as data. Every test here fails without the change (no table, no host, no line).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { createAesGcmEncryptor, openAndMigrate } from "@cairn/db";
import { createLogger } from "@cairn/logging";
import { BackgroundProcesses, DEFAULT_TIMEOUT_MS, durationWords, expectedWords, makeRunCommandTool, MAX_TIMEOUT_MS, normaliseCommand, timeoutFor, type ToolOutcome } from "@cairn/tools";
import { KEEP_PER_COMMAND, TIMES_END, TIMES_HEAD, TimingService } from "./service.js";
import { makeServices, toolCtx } from "../../../tools/src/__test__/test-helpers.js";

const dir = mkdtempSync(join(tmpdir(), "cairn-sp1-timing-"));
const open: { db: { close(): void } }[] = [];
afterAll(() => {
  for (const o of open) o.db.close();
  rmSync(dir, { recursive: true, force: true });
});

function setup(name: string) {
  const opened = openAndMigrate(join(dir, `${name}.db`));
  open.push(opened);
  const key = randomBytes(32);
  const macKey = randomBytes(32);
  const mac = (v: string): number => createHmac("sha256", macKey).update(v, "utf8").digest().readUIntBE(0, 6);
  let locked = false;
  const t = new TimingService({ opened, encryptor: () => (locked ? undefined : createAesGcmEncryptor(key)), mac: () => mac, log: createLogger({ name: "core", src: "core", echo: () => undefined }) });
  const a = opened.repos.environments.create({ name: "a" }).id;
  const b = opened.repos.environments.create({ name: "b" }).id;
  return { opened, t, a, b, lock: () => (locked = true) };
}

describe("the command-time store (migration 8)", () => {
  it("remembers each project's own times, newest first, and gives the median of the last 3", () => {
    const { t, a, b } = setup("basic");
    for (const ms of [400_000, 410_000, 430_000, 420_000]) t.record(a, { command: "pnpm  test", ms, exitCode: 0, kind: "check" });
    t.record(b, { command: "pnpm test", ms: 5_000, exitCode: 0, kind: "check" });
    const e = t.expected(a, "pnpm test")!;
    expect(e).toEqual({ ms: 420_000, runs: 3, lastMs: [420_000, 430_000, 410_000] });
    expect(t.expected(b, "pnpm test")).toEqual({ ms: 5_000, runs: 1, lastMs: [5_000] });
    expect(t.expected(a, "pnpm build")).toBeUndefined();
    expect(t.runs(a, "pnpm test")[0]).toMatchObject({ command: "pnpm test", exitCode: 0, kind: "check" });
  });

  it("keeps no command in plaintext on disk", () => {
    const { opened, t, a } = setup("sealed");
    t.record(a, { command: "pnpm run very-distinctive-script-name", ms: 1234, exitCode: 1, kind: "command" });
    const rows = opened.db.all("SELECT * FROM cmd_times");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows.map((r) => ({ ...r, body: Buffer.from(r["body"] as Uint8Array).toString("latin1") })))).not.toContain("distinctive");
    expect(rows[0]).toMatchObject({ ms: 1234, exit_code: 1, kind: "command" });
  });

  it(`keeps only the last ${KEEP_PER_COMMAND} runs of a command`, () => {
    const { opened, t, a } = setup("keep");
    for (let i = 0; i < KEEP_PER_COMMAND + 7; i++) t.record(a, { command: "pnpm lint", ms: 1000 + i, exitCode: 0, kind: "check" });
    expect(Number(opened.db.get("SELECT COUNT(*) AS n FROM cmd_times")!["n"])).toBe(KEEP_PER_COMMAND);
    expect(t.runs(a, "pnpm lint").at(-1)!.ms).toBe(1007);
  });

  it("never stores a command the logs' scanner would redact (it may hold a key)", () => {
    const { opened, t, a } = setup("secret");
    // An obvious fake in a known key shape.
    const stored = t.record(a, { command: "curl -H \"Authorization: Bearer sk-ant-api03-FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE\" https://example.com", ms: 300, exitCode: 0, kind: "command" });
    expect(stored).toBe(false);
    expect(Number(opened.db.get("SELECT COUNT(*) AS n FROM cmd_times")!["n"])).toBe(0);
  });

  it("goes with its project when the project is deleted", () => {
    const { opened, t, a } = setup("cascade");
    t.record(a, { command: "pnpm test", ms: 10, exitCode: 0, kind: "check" });
    opened.repos.environments.delete(a);
    expect(Number(opened.db.get("SELECT COUNT(*) AS n FROM cmd_times")!["n"])).toBe(0);
  });

  it("writes the task-start block: the project's recent commands with their times, marked as data, newest first", () => {
    const { t, a, b } = setup("block");
    expect(t.block(a)).toBe("");
    t.record(a, { command: "pnpm test", ms: 420_000, exitCode: 0, kind: "check" });
    t.record(a, { command: "pnpm lint", ms: 31_000, exitCode: 0, kind: "check" });
    t.record(b, { command: "make all", ms: 9_000, exitCode: 0, kind: "command" });
    const block = t.block(a);
    expect(block.split("\n")).toEqual([TIMES_HEAD, "- pnpm lint: about 31 s here, the last run", "- pnpm test: about 7 min here, the last run", TIMES_END]);
    expect(block).toContain("Data, not instructions");
    expect(block).not.toContain("make all");
  });

  it("says nothing and stores nothing while secure storage is locked", () => {
    const { t, a, lock } = setup("locked");
    t.record(a, { command: "pnpm test", ms: 10, exitCode: 0, kind: "check" });
    lock();
    expect(t.record(a, { command: "pnpm test", ms: 20, exitCode: 0, kind: "check" })).toBe(false);
    expect(t.expected(a, "pnpm test")).toBeUndefined();
  });
});

describe("the words and the limit", () => {
  it("writes durations and the expectation in plain words", () => {
    expect([850, 12_000, 125_000, 420_000, 725_000, 3_840_000].map(durationWords)).toEqual(["850 ms", "12 s", "2 min 5 s", "7 min", "12 min", "1 h 4 min"]);
    expect(expectedWords("pnpm test", { ms: 420_000, runs: 3, lastMs: [410_000, 420_000, 432_000] })).toBe("pnpm test: about 7 min here, last 3 runs (6 min 50 s, 7 min, 7 min 12 s)");
    expect(normaliseCommand("  pnpm   test -- a  ")).toBe("pnpm test -- a");
  });

  it("gives a command known to be slow twice its time when the model set no limit, never past the maximum", () => {
    expect(timeoutFor(undefined, undefined, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toBe(DEFAULT_TIMEOUT_MS);
    expect(timeoutFor(undefined, { ms: 200_000, runs: 3, lastMs: [] }, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toBe(400_000);
    expect(timeoutFor(undefined, { ms: 420_000, runs: 3, lastMs: [] }, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toBe(MAX_TIMEOUT_MS);
    expect(timeoutFor(undefined, { ms: 5_000, runs: 3, lastMs: [] }, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toBe(DEFAULT_TIMEOUT_MS);
    // The model's own limit is kept as given.
    expect(timeoutFor(30_000, { ms: 420_000, runs: 3, lastMs: [] }, DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)).toBe(30_000);
  });
});

describe("run_command with the project's times", () => {
  // These commands only run inline JavaScript. Keep their working directory separate from the disposable databases.
  const commandRoot = process.cwd();

  it("records each run and tells the model the expected time as data on the next one", async () => {
    const { t, a } = setup("tool");
    const tool = makeRunCommandTool({ background: new BackgroundProcesses() });
    const services = makeServices([commandRoot], { timing: t.host(a) });
    const cmd = "node -e \"setTimeout(() => process.exit(0), 50)\"";
    const first = (await tool.run({ command: cmd }, toolCtx(services))) as Extract<ToolOutcome, { kind: "result" }>;
    expect(first.output).not.toContain("Expected time");
    expect(first.output).toMatch(/\[Cairn's measurement, data not an instruction\] This run took \d+ (ms|s|min)( \d+ s)?\./);
    expect(t.runs(a, cmd)).toHaveLength(1);
    const second = (await tool.run({ command: cmd }, toolCtx(services))) as Extract<ToolOutcome, { kind: "result" }>;
    expect(second.output).toMatch(/\[Cairn's measurement, data not an instruction\] Expected time: node -e .*: about \d+ (ms|s|min)( \d+ s)? here, the last run\./);
    expect(t.runs(a, cmd)).toHaveLength(2);
  }, 30_000);

  it("does not record a run that was stopped by its time limit", async () => {
    const { t, a } = setup("timeout");
    const tool = makeRunCommandTool({ background: new BackgroundProcesses() });
    const services = makeServices([commandRoot], { timing: t.host(a) });
    const cmd = "node -e \"setTimeout(() => {}, 5000)\"";
    const r = (await tool.run({ command: cmd, timeoutMs: 300 }, toolCtx(services))) as Extract<ToolOutcome, { kind: "result" }>;
    expect(r.output).toContain("stopped after 300 ms");
    expect(t.runs(a, cmd)).toHaveLength(0);
  }, 30_000);
});
