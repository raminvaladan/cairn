/**
 * Proofs for `run_command` (brief §5.4, §5.6): a timeout, cancellation and a background form; the **whole process
 * tree** ended on cancel and on timeout (a grandchild process is proven dead); the working directory confined; and a
 * child environment that carries OS variables but never the app's own `CAIRN_*` variables (so a provider key is never
 * handed to a child). Real processes are spawned and really killed; everything is cleaned up.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BackgroundProcesses, childEnvironment, makeRunCommandTool } from "./run-command.js";
import type { ToolOutcome } from "./tool.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

let root: string;
let sleeper: string;
let pidSeq = 0;
const background = new BackgroundProcesses();
const runCommand = makeRunCommandTool({ background });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "cairn-cmd-"));
  sleeper = join(root, "sleeper.js");
  // A node parent that spawns a node grandchild and writes the grandchild's pid to the file named in argv[2], then
  // both run forever. The pid is signalled through a file (not stdout), so capturing it does not depend on how fast
  // the shell forwards stdout under a loaded machine (LESSONS P6.7).
  writeFileSync(
    sleeper,
    `const fs = require("node:fs");
const cp = require("node:child_process");
const child = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 100000)"], { stdio: "ignore" });
fs.writeFileSync(process.argv[2], String(child.pid));
setInterval(() => {}, 100000);
`,
  );
});
afterAll(() => {
  background.killAll();
  rmSync(root, { recursive: true, force: true });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const readPid = (file: string): number => (existsSync(file) ? Number(readFileSync(file, "utf8").trim()) || 0 : 0);
async function waitPid(file: string, deadlineMs: number): Promise<number> {
  const until = Date.now() + deadlineMs;
  for (;;) {
    const pid = readPid(file);
    if (pid > 0) return pid;
    if (Date.now() > until) return 0;
    await sleep(50);
  }
}
/** waitPid without setTimeout, for a test whose setTimeout is faked: polls between event-loop turns, 20 ms apart. */
async function waitPidRealTime(file: string, deadlineMs: number): Promise<number> {
  const until = Date.now() + deadlineMs;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const pid = readPid(file);
    if (pid > 0) return pid;
    if (Date.now() > until) return 0;
    Atomics.wait(pause, 0, 0, 20);
    await new Promise((r) => setImmediate(r));
  }
}
/** A fresh pidfile path and the command that runs the sleeper, writing its grandchild pid there. */
function sleeperCmd(): { pidfile: string; command: string } {
  const pidfile = join(root, `pid-${pidSeq++}.txt`);
  return { pidfile, command: `node "${sleeper}" "${pidfile}"` };
}

/** Run a command. Returns the outcome; the controller lets a test cancel it. */
function run(command: string, opts: { timeoutMs?: number; background?: boolean }, ctl = new AbortController()): Promise<ToolOutcome> {
  const ctx = toolCtx(makeServices([root]), { signal: ctl.signal });
  return runCommand.run({ command, ...opts }, ctx) as Promise<ToolOutcome>;
}

describe("run_command — process tree, timeout, cancel", () => {
  it("ends the whole process tree on timeout (the grandchild is dead)", async () => {
    // S1: the tool's timer runs on a fake clock that moves only once the grandchild exists. Before, a real 4 s timeout
    // raced the start of PowerShell, node and the grandchild, which took 1.8–2.3 s during a package build and
    // 2.8–6.5 s with 8 busy CPU loops (12–14 s with 16): when the timeout won, the tree was ended before the
    // grandchild was born and the test failed with "expected 0 to be greater than 0" (P9b, M2). The proof is the same:
    // a running grandchild, the timeout, the whole tree ended. Only setTimeout is faked: the child's exit is real I/O.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { pidfile, command } = sleeperCmd();
      const pending = run(command, { timeoutMs: 4000 }) as Promise<{ ok: boolean; output: string }>;
      const childPid = await waitPidRealTime(pidfile, 40_000);
      expect(childPid, "the grandchild never started (40 s)").toBeGreaterThan(0);
      expect(isAlive(childPid)).toBe(true);
      vi.advanceTimersByTime(4000);
      const outcome = await pending;
      expect(outcome.ok).toBe(false);
      expect(outcome.output).toContain("stopped after 4000 ms");
      expect(outcome.output).toContain("process tree");
      vi.useRealTimers();
      await sleep(300); // let the OS reap
      expect(isAlive(childPid), `grandchild ${childPid} should be dead`).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  }, 60000);

  it("ends the whole process tree on cancel (the grandchild is dead)", async () => {
    const { pidfile, command } = sleeperCmd();
    const ctl = new AbortController();
    const p = run(command, { timeoutMs: 30000 }, ctl);
    // Up to 40 s for the grandchild to start: it is a precondition, not what is proven, and starting PowerShell, node
    // and the grandchild took 12–14 s with 16 busy CPU loops (S1; at 10 s this failed with "expected 0 to be greater
    // than 0"). The wait ends the moment the pid is there.
    const childPid = await waitPid(pidfile, 40_000);
    expect(childPid, "the grandchild never started (40 s)").toBeGreaterThan(0);
    ctl.abort();
    const outcome = (await p) as { output: string };
    expect(outcome.output).toContain("cancelled");
    await sleep(300);
    expect(isAlive(childPid), `grandchild ${childPid} should be dead`).toBe(false);
  }, 60000);

  it("runs an ordinary command and reports its exit code and output", async () => {
    const out = (await run("node -e \"process.stdout.write('hello-from-child'); process.exit(3)\"", {})) as { ok: boolean; exitCode?: number; output: string };
    expect(out.exitCode).toBe(3);
    expect(out.ok).toBe(false);
    expect(out.output).toContain("hello-from-child");
  }, 15000);

  it("starts a background command and returns at once; killAll ends it", async () => {
    const { pidfile, command } = sleeperCmd();
    const out = (await run(command, { background: true })) as { output: string };
    expect(out.output).toMatch(/background/i);
    expect(background.size).toBeGreaterThan(0);
    const childPid = await waitPid(pidfile, 40_000); // a precondition: see the cancel test above (S1)
    expect(childPid, "the grandchild never started (40 s)").toBeGreaterThan(0);
    expect(isAlive(childPid)).toBe(true);
    background.killAll();
    await sleep(300);
    expect(isAlive(childPid)).toBe(false);
  }, 60000);

  it("caps output shown to the model but keeps the whole output", async () => {
    const out = (await run(`node -e "process.stdout.write('A'.repeat(200000))"`, {})) as { output: string; fullOutput?: string };
    expect(out.fullOutput).toBeDefined();
    expect((out.fullOutput ?? "").length).toBeGreaterThan(out.output.length);
    expect(out.output).toContain("read_output");
  }, 15000);

  it("refuses a working directory outside the project", async () => {
    const ctx = toolCtx(makeServices([root]));
    const out = (await runCommand.run({ command: "echo hi", cwd: join(root, "..", "elsewhere") }, ctx)) as { ok: boolean; refusedGuard?: string };
    expect(out.ok).toBe(false);
    expect(out.refusedGuard).toBe("confinement");
  });
});

describe("run_command — child environment", () => {
  it("passes OS variables and commandEnv, but never the app's own CAIRN_* variables", () => {
    const services = makeServices([root], { commandEnv: { FOO: "bar", CAIRN_EVIL: "should-not-pass" } });
    const env = childEnvironment(services, { PATH: "/usr/bin", CAIRN_API_KEY: "secret-key-value", RANDOM_APP_VAR: "x" } as NodeJS.ProcessEnv);
    expect(env["PATH"]).toBe("/usr/bin");
    expect(env["FOO"]).toBe("bar");
    expect(env["CAIRN_API_KEY"]).toBeUndefined();
    expect(env["CAIRN_EVIL"]).toBeUndefined();
    expect(env["RANDOM_APP_VAR"]).toBeUndefined(); // not on the inherited allowlist
  });

  it("a real child cannot see CAIRN_* from the parent process", async () => {
    const prev = process.env["CAIRN_API_KEY"];
    process.env["CAIRN_API_KEY"] = "PLANTED-should-never-reach-a-child";
    try {
      const out = (await run(`node -e "process.stdout.write('key=' + (process.env.CAIRN_API_KEY || 'none'))"`, {})) as { output: string };
      expect(out.output).toContain("key=none");
      expect(out.output).not.toContain("PLANTED");
    } finally {
      if (prev === undefined) delete process.env["CAIRN_API_KEY"];
      else process.env["CAIRN_API_KEY"] = prev;
    }
  }, 15000);
});
