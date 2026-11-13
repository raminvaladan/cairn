/**
 * P8 — detection of a project's checks from its own scripts and config, the proof card built from events alone, and
 * the git branch read for the home page.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { StoredEvent } from "@cairn/protocol";
import { detectChecks } from "./detect.js";
import { gitBranch } from "./git.js";
import { proofCard, taskStartSeq } from "../session/proof.js";

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const project = (files: Record<string, string>) => {
  dir = mkdtempSync(join(tmpdir(), "cairn-detect-"));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(join(dir, p, ".."), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return dir;
};

describe("detectChecks", () => {
  it("reads the project's scripts through its package manager, in run order", () => {
    const d = project({ "package.json": JSON.stringify({ scripts: { build: "next build", test: "vitest run", lint: "eslint .", typecheck: "tsc --noEmit" } }), "pnpm-lock.yaml": "" });
    expect(detectChecks(d)).toEqual({
      detected: [
        { kind: "typecheck", command: "pnpm run typecheck", source: 'package.json script "typecheck"' },
        { kind: "lint", command: "pnpm run lint", source: 'package.json script "lint"' },
        { kind: "test", command: "pnpm run test", source: 'package.json script "test"' },
        { kind: "build", command: "pnpm run build", source: 'package.json script "build"' },
      ],
      manager: "pnpm (pnpm-lock.yaml)",
    });
  });
  it("never takes npm's placeholder test, and never invents a tool the project does not have", () => {
    const d = project({ "package.json": JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }), "tsconfig.json": "{}" });
    // tsconfig.json alone is not enough: TypeScript is not installed here.
    expect(detectChecks(d).detected).toEqual([]);
  });
  it("uses a tool's config only with the tool installed, and never lets npx download", () => {
    const d = project({ "package.json": "{}", "tsconfig.json": "{}", "node_modules/.bin/tsc.cmd": "", "eslint.config.js": "export default []", "node_modules/.bin/eslint": "" });
    expect(detectChecks(d).detected.map((c) => c.command)).toEqual(["npx --no-install tsc --noEmit", "npx --no-install eslint ."]);
  });
  it("names the manager from packageManager, yarn.lock, or says npm when there is no lock file", () => {
    expect(detectChecks(project({ "package.json": JSON.stringify({ packageManager: "yarn@4.1.0", scripts: { test: "jest" } }) })).detected[0]!.command).toBe("yarn run test");
    rmSync(dir, { recursive: true, force: true });
    expect(detectChecks(project({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }) }))).toMatchObject({ manager: "npm (no lock file, so npm)" });
  });
});

describe("gitBranch", () => {
  it("reads HEAD: a branch, a detached commit, or nothing outside a repository", () => {
    const d = project({ ".git/HEAD": "ref: refs/heads/feature/p8\n", "src/a.ts": "" });
    expect(gitBranch(join(d, "src"))).toBe("feature/p8");
    writeFileSync(join(d, ".git", "HEAD"), `${"ab12cd3".padEnd(40, "0")}\n`);
    expect(gitBranch(d)).toBe("detached at ab12cd3");
  });
});

let seq = 0;
const ev = (type: string, payload: unknown, turnId: string | null = "T"): StoredEvent => ({ id: String(seq), sessionId: "S", seq: seq++, type, v: 1, ts: "2026-11-13T00:00:00Z", turnId, stepId: null, parentId: null, payload, checksum: "x" }) as StoredEvent;

describe("proofCard (from events only)", () => {
  it("uses the last result per check, says not run for a confirmed check without one, and ignores the model's words", () => {
    seq = 0;
    const events = [
      ev("turn.started", { trigger: "user" }),
      ev("done.defined", { checks: [{ kind: "test", command: "npm test" }], by: "cairn" }),
      ev("file.changed", { path: "a.ts", beforeHash: null, afterHash: "a".repeat(64), added: 3, removed: 0 }),
      ev("check.started", { checkId: "1", kind: "test", command: "npm test", round: 1 }),
      ev("check.result", { checkId: "1", ok: false, exitCode: 1, counts: { passed: 2, failed: 1, skipped: 0 }, durationMs: 10, unit: "tests", countsFound: true }),
      ev("verify.ended", { round: 1, ceiling: 3, outcome: "fed_back", failed: ["test"] }),
      ev("turn.started", { trigger: "check_failed" }),
      ev("message.model.completed", { messageId: "M", modelId: "m", stopReason: "end", content: [{ type: "text", text: "All checks pass and the build is green." }] }),
      ev("check.started", { checkId: "2", kind: "test", command: "npm test", round: 2 }),
      ev("check.result", { checkId: "2", ok: true, exitCode: 0, counts: { passed: 3, failed: 0, skipped: 0 }, durationMs: 12, unit: "tests", countsFound: true }),
      ev("verify.ended", { round: 2, ceiling: 3, outcome: "passed", failed: [] }),
    ];
    expect(taskStartSeq(events)).toBe(0);
    const card = proofCard(events, { fromSeq: 0, confirmed: ["lint", "test", "build"] });
    expect(card.verdict).toBe("done");
    expect(card.rounds).toBe(2);
    expect(card.checks.map((l) => [l.kind, l.result])).toEqual([
      ["lint", "not_run"],
      ["test", { ok: true, passed: 3, failed: 0, skipped: 0 }],
      ["build", "not_run"],
    ]);
    // The model said the build is green; the card says it did not run.
    expect(card.build).toBe("not_run");
    expect(card.fileStats).toEqual([{ path: "a.ts", added: 3, removed: 0 }]);
  });
  it("a stopped check is 'stopped' and the verdict is not done", () => {
    seq = 0;
    const card = proofCard(
      [
        ev("turn.started", { trigger: "user" }),
        ev("done.defined", { checks: [{ kind: "build", command: "npm run build" }], by: "user" }),
        ev("check.started", { checkId: "1", kind: "build", command: "npm run build" }),
        ev("check.result", { checkId: "1", ok: false, exitCode: -1, counts: { passed: 0, failed: 0, skipped: 0 }, durationMs: 5, countsFound: false, stopped: "cancelled" }),
      ],
      { fromSeq: 0 },
    );
    expect(card.checks[0]!.result).toBe("stopped");
    expect(card.build).toBe("not_run");
    expect(card.verdict).toBe("failed");
  });
});
