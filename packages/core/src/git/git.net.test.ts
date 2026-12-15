/**
 * P12 — git and GitHub through the real loop, the real tools and the real permission engine, against the scripted fake
 * provider (7313) and the recorded GitHub stand-in (7312). No real provider, GitHub account, token or network call:
 * the token is a made-up placeholder, remotes are local bare repositories in a temp folder, removed after.
 *
 * 1. A scripted session creates a branch, edits a file, commits, pushes, opens a pull request, commits again, pushes
 *    and updates the pull request: the bare remote holds exactly those commits; the stand-in received exactly the
 *    expected calls.
 * 2. A rewritten-history push (the git tool's `force`, and `git push --force` as a command) is asked in all five modes
 *    with its consequences and without "always"; with no, the remote is byte for byte unchanged; with yes it happens;
 *    stored "always allow" rules for pushing do not cover it, and an "always" answer stores no rule.
 * 3. The token: after a full session it is in no database file, log line, event, export or request to the fake
 *    provider; it is only in secure storage and in the Authorization header the stand-in received.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Mode, StoredEvent } from "@cairn/protocol";
import { exportSessionChatJsonl, exportSessionEventsJsonl } from "@cairn/db";
import { createLogger } from "@cairn/logging";
import { detectShell } from "@cairn/tools";
import { FakeProvider } from "@cairn/providers/fake";
import { GitHubStandin } from "../../../../tests/e2e/github-standin.js";
import { calls, makeKit, resetCallIds, say, type Kit } from "../__test__/kit.js";
import { GitHubService, TOKEN_SECRET } from "./github.js";
import { pushEnvFor } from "./service.js";
import { githubRepoOf, parseStatus, stripCredentials } from "./repo.js";

const TOKEN = "PLACEHOLDER-gho-p12-marker-token-not-real-7c1f9a";
const CLIENT_ID = "PLACEHOLDER-p12-client";
const REPO = "upfork-test/sample";
const MODES: Mode[] = ["manual", "accept_edits", "plan", "bypass", "auto"];

const fake = new FakeProvider({ script: {} });
let root: string;
let work: string;
let bare: string;
let standin: GitHubStandin;
let kit: Kit;

const run = (args: string[], cwd: string): string => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

/** Every file of a folder as relative path → sha256, for a byte-for-byte comparison of the bare remote. */
function snapshot(dir: string, base = dir, out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) snapshot(p, base, out);
    else out.set(p.slice(base.length), createHash("sha256").update(readFileSync(p)).digest("hex"));
  }
  return out;
}

beforeAll(() => fake.start(7313));
afterAll(() => fake.stop());

beforeEach(async () => {
  resetCallIds();
  root = mkdtempSync(join(tmpdir(), "cairn-p12-"));
  bare = join(root, "remote.git");
  work = join(root, "work");
  run(["init", "-q", "--bare", "-b", "main", bare], root);
  run(["init", "-q", "-b", "main", work], root);
  for (const [k, v] of [["user.email", "test@example.invalid"], ["user.name", "Test"], ["core.autocrlf", "false"], ["cairn.githubRepo", REPO]]) run(["config", k!, v!], work);
  writeFileSync(join(work, "README.md"), "# Sample\n");
  run(["add", "."], work);
  run(["commit", "-q", "-m", "first"], work);
  run(["remote", "add", "origin", bare], work);
  run(["push", "-q", "-u", "origin", "main"], work);
  standin = new GitHubStandin({ clientId: CLIENT_ID, token: TOKEN, login: "upfork-tester", repos: { [REPO]: bare }, pendingPolls: 1, interval: 1 });
  await standin.start(7312);
  kit = await makeKit(fake, { realTools: true, shell: detectShell(), environments: true, github: { webUrl: standin.webUrl, apiUrl: standin.apiUrl, clientId: CLIENT_ID } });
});

afterEach(async () => {
  kit.close();
  await standin.stop();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

async function signIn(): Promise<void> {
  const started = await kit.git.op({ op: "github.signin.start" });
  if (started?.op !== "github.signin.start") throw new Error("no flow");
  expect(started.flow.userCode).toBe(standin.userCode);
  const first = await kit.git.op({ op: "github.signin.poll", flowId: started.flow.flowId });
  expect(first?.op === "github.signin.poll" && first.poll.state).toBe("pending");
  const second = await kit.git.op({ op: "github.signin.poll", flowId: started.flow.flowId });
  expect(second?.op === "github.signin.poll" && second.poll.account).toMatchObject({ signedIn: true, login: "upfork-tester", configured: true });
}

it("reuses an encrypted GitHub session after recreating the service and renews concurrent 401s once", async () => {
  let renewals = 0;
  const config = { webUrl: standin.webUrl, apiUrl: standin.apiUrl, clientId: CLIENT_ID };
  const service = () => new GitHubService({
    config, opened: kit.opened, secrets: () => kit.secrets, log: createLogger({ name: "test", src: "core" }),
    fetch: async (target, init) => {
      const url = new URL(String(target));
      if (url.pathname === "/login/device/code") {
        expect(new URLSearchParams(String(init?.body)).get("scope")).toBe("repo offline_access");
        return Response.json({ device_code: "device", user_code: "PAIR", verification_uri: config.webUrl, interval: 1 });
      }
      if (url.pathname === "/login/oauth/access_token") {
        const form = new URLSearchParams(String(init?.body));
        if (form.get("grant_type") === "refresh_token") {
          expect(form.get("refresh_token")).toBe("fixture-refresh");
          renewals++;
          return Response.json({ access_token: "fixture-new", refresh_token: "fixture-next", expires_in: 3600 });
        }
        return Response.json({ access_token: "fixture-old", refresh_token: "fixture-refresh", expires_in: 3600 });
      }
      if (url.pathname === "/api/user") return Response.json({ login: "tester" });
      if (new Headers(init?.headers).get("authorization") === "Bearer fixture-new") return Response.json({ ok: true });
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    },
  });
  const original = service();
  const flow = await original.startSignIn();
  expect((await original.pollSignIn(flow.flowId)).state).toBe("done");
  const restarted = service();
  expect(restarted.account()).toMatchObject({ signedIn: true, login: "tester" });
  expect(await Promise.all([restarted.api("GET", "/probe"), restarted.api("GET", "/probe")])).toEqual([{ ok: true }, { ok: true }]);
  expect(renewals).toBe(1);
  expect(service().token()).toBe("fixture-new");
  expect(restarted.signOut().signedIn).toBe(false);
  expect(service().token()).toBeUndefined();
});

function start(text: string, mode: Mode, onEvent?: (e: StoredEvent) => void) {
  return kit.agent.run({ action: "start", title: text, model: { accountId: kit.accountId, modelKey: "fake-model" }, folders: [work], mode, text }, { onQuestion: "stop", ...(onEvent ? { onEvent } : {}) });
}

describe("P12 proof 1 — commit, push, pull request end to end", () => {
  it("reads local Git while signed out and leaves hosted pull requests behind sign-in", async () => {
    fake.load({ turns: [calls({ name: "git_status", args: {} }), say("I checked the local repository.")] });
    const result = await start("Check the local Git branch", "bypass");
    const output = kit.opened.events.read(result.sessionId).find((event) => event.type === "tool.result");
    expect(output?.payload).toMatchObject({ ok: true, output: expect.stringContaining("Local Git status (read from this computer)\nOn branch ") });
    expect(fake.requests.filter(({ path }) => path.endsWith("/chat/completions")).at(-1)?.body).toContain("Label facts from local Git as local.");
    const hosted = await kit.git.op({ op: "github.pr", target: { sessionId: result.sessionId } });
    expect(hosted).toMatchObject({ op: "github.pr", view: { pr: null, why: "Sign in to GitHub to see and open pull requests." } });
    expect(standin.calls()).toEqual([]);
  });
  it("a scripted session branches, commits, pushes, opens a PR, commits again, pushes and updates it", async () => {
    await signIn();
    fake.load({
      acceptKeys: ["PLACEHOLDER.p5.loop.key.not.real"],
      models: [{ id: "fake-model" }],
      turns: [
        calls({ name: "git_branch", args: { action: "create", name: "feature/greeting" } }),
        calls({ name: "write_file", args: { path: "greeting.txt", content: "hello\n" } }),
        calls({ name: "git_stage", args: { paths: ["greeting.txt"] } }),
        calls({ name: "git_commit", args: { message: "Add a greeting" } }),
        calls({ name: "git_push", args: {} }),
        calls({ name: "github_pr_open", args: { title: "Add a greeting", body: "Adds greeting.txt." } }),
        calls({ name: "write_file", args: { path: "greeting.txt", content: "hello, world\n" } }),
        calls({ name: "git_stage", args: { paths: ["greeting.txt"] } }),
        calls({ name: "git_commit", args: { message: "Say hello to the world" } }),
        calls({ name: "git_push", args: {} }),
        calls({ name: "github_pr_update", args: { body: "Adds greeting.txt, now to the whole world." } }),
        calls({ name: "git_status", args: {} }),
        say("Opened and updated the pull request."),
      ],
    });
    const events: StoredEvent[] = [];
    const done = await start("Add a greeting and open a pull request for it", "bypass", (e) => events.push(e));
    expect(done.outcome.status).toBe("done");
    const results = events.filter((e) => e.type === "tool.result").map((e) => e.payload as { ok: boolean; output: string });
    expect(results.every((r) => r.ok), results.filter((r) => !r.ok).map((r) => r.output).join("\n")).toBe(true);

    // The bare remote holds exactly those commits, on exactly those branches.
    expect(run(["for-each-ref", "--format=%(refname)", "refs/heads"], bare).trim().split("\n").sort()).toEqual(["refs/heads/feature/greeting", "refs/heads/main"]);
    expect(run(["log", "--format=%s", "feature/greeting"], bare).trim().split("\n")).toEqual(["Say hello to the world", "Add a greeting", "first"]);
    expect(run(["rev-parse", "feature/greeting"], bare).trim()).toBe(run(["rev-parse", "HEAD"], work).trim());
    expect(run(["show", "feature/greeting:greeting.txt"], bare)).toBe("hello, world\n");

    // The stand-in received exactly the expected calls, in order.
    const sha = run(["rev-parse", "HEAD"], work).trim();
    const sha1 = run(["rev-parse", "HEAD~1"], work).trim();
    expect(standin.calls()).toEqual([
      "POST /login/device/code",
      "POST /login/oauth/access_token",
      "POST /login/oauth/access_token",
      "GET /api/user",
      `POST /api/repos/${REPO}/pulls`,
      `GET /api/repos/${REPO}/pulls/1`,
      `GET /api/repos/${REPO}/commits/${sha1}/check-runs?per_page=100`,
      `GET /api/repos/${REPO}/pulls?state=all&head=upfork-test%3Afeature%2Fgreeting&per_page=10`,
      `PATCH /api/repos/${REPO}/pulls/1`,
      `GET /api/repos/${REPO}/pulls/1`,
      `GET /api/repos/${REPO}/commits/${sha}/check-runs?per_page=100`,
    ]);
    expect(JSON.parse(standin.requests[4]!.body)).toEqual({ head: "feature/greeting", base: "main", title: "Add a greeting", body: "Adds greeting.txt." });
    expect(JSON.parse(standin.requests[8]!.body)).toEqual({ body: "Adds greeting.txt, now to the whole world." });
    expect(standin.pulls).toEqual([{ number: 1, repo: REPO, title: "Add a greeting", body: "Adds greeting.txt, now to the whole world.", head: "feature/greeting", base: "main", state: "open" }]);

    // The window's view of the PR: state, checks, the branch's two commits.
    const view = await kit.git.op({ op: "github.pr", target: { sessionId: done.sessionId } });
    expect(view?.op === "github.pr" && view.view.pr).toMatchObject({ number: 1, state: "open", base: "main", head: "feature/greeting", headSha: sha, checks: { total: 1, passed: 1, failed: 0, pending: 0 } });
    expect(view?.op === "github.pr" && view.view.pr?.commits.map((c) => c.subject)).toEqual(["Say hello to the world", "Add a greeting"]);

    // ── Proof 3: the token is only in secure storage and in the Authorization header. ──
    expect(kit.secrets.get(TOKEN_SECRET)).toBe(TOKEN);
    const found: string[] = [];
    const scan = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) scan(p);
        else if (readFileSync(p).includes(Buffer.from(TOKEN, "utf8"))) found.push(p);
      }
    };
    scan(kit.dir);
    expect(found, "database files, backups, stored outputs").toEqual([]);
    expect(kit.logLines.filter((l) => l.includes(TOKEN))).toEqual([]);
    expect(JSON.stringify(kit.opened.events.read(done.sessionId))).not.toContain(TOKEN);
    expect(exportSessionEventsJsonl(kit.opened.db, done.sessionId)).not.toContain(TOKEN);
    expect(exportSessionChatJsonl(kit.opened.db, done.sessionId)).not.toContain(TOKEN);
    expect(JSON.stringify(fake.requests)).not.toContain(TOKEN);
    const withHeader = standin.requests.filter((r) => r.path.startsWith("/api/"));
    expect(withHeader.every((r) => r.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(standin.requests.some((r) => r.body.includes(TOKEN) || r.otherHeaders.includes(TOKEN) || r.path.includes(TOKEN))).toBe(false);
    // The repository's own config never learned it either.
    expect(readFileSync(join(work, ".git", "config"), "utf8")).not.toContain(TOKEN);
    console.log(`[p12] proof 1: the stand-in received exactly the 11 expected calls; bare remote: 3 commits on feature/greeting. proof 3: token in 0 files under the data folder, 0 log lines, 0 events/exports, 0 provider requests`);

    // Sign-out removes the token.
    const out = await kit.git.op({ op: "github.signout" });
    expect(out?.op === "github.signout" && out.account.signedIn).toBe(false);
    expect(kit.secrets.has(TOKEN_SECRET)).toBe(false);
  }, 120_000);
});

describe("P12 proof 2 — a rewritten-history push is asked in every mode, never covered by a rule", () => {
  /** A pushed feature branch, then its last commit amended locally, so only a forced push can bring it to the remote. */
  function diverged(): { remoteSha: string; localSha: string } {
    run(["switch", "-q", "-c", "feature/x"], work);
    writeFileSync(join(work, "x.txt"), "one\n");
    run(["add", "."], work);
    run(["commit", "-q", "-m", "x one"], work);
    run(["push", "-q", "-u", "origin", "feature/x"], work);
    const remoteSha = run(["rev-parse", "HEAD"], work).trim();
    writeFileSync(join(work, "x.txt"), "one, rewritten\n");
    run(["commit", "-q", "-a", "--amend", "-m", "x one, rewritten"], work);
    return { remoteSha, localSha: run(["rev-parse", "HEAD"], work).trim() };
  }

  it("asked in all five modes with its consequences; no leaves the remote byte for byte unchanged; yes does it", async () => {
    const { remoteSha, localSha } = diverged();
    const before = snapshot(bare);
    const env = () => kit.opened.repos.environments.list()[0]!;
    let rulesAdded = false;
    const forms = [
      { name: "git_push", args: { force: true } },
      { name: "run_command", args: { command: "git push --force origin feature/x" } },
    ];
    for (const form of forms) {
      for (const mode of MODES) {
        fake.load({ acceptKeys: ["PLACEHOLDER.p5.loop.key.not.real"], models: [{ id: "fake-model" }], turns: [calls(form), say("stopped")] });
        const events: StoredEvent[] = [];
        const first = await start(`force push (${form.name}, ${mode})`, mode, (e) => events.push(e));
        if (!rulesAdded) {
          // The broadest "always allow" a person could have saved for pushing, in this environment.
          for (const r of [{ tool: "git_push", pattern: "push origin HEAD" }, { tool: "git_push", pattern: "push" }, { tool: "run_command", pattern: "git push" }, { tool: "run_command", pattern: "git" }]) kit.opened.repos.permissionRules.create({ environmentId: env().id, tool: r.tool, pattern: r.pattern, decision: "allow" });
          rulesAdded = true;
        }
        expect(first.outcome.status, `${form.name} in ${mode}`).toBe("needs_user");
        const asked = events.find((e) => e.type === "permission.asked")?.payload as { consequence?: string; always?: boolean; risk: string; detail: string } | undefined;
        expect(asked, `${form.name} in ${mode}`).toBeDefined();
        expect(asked!.always).toBe(false);
        expect(asked!.risk).toBe("high");
        expect(asked!.consequence).toMatch(/rewrites .* on the remote\. Commits pushed there by anyone else since your last fetch are lost\. It cannot be undone from here\./);
        await kit.agent.run({ action: "answer", sessionId: first.sessionId, text: "no" }, { onQuestion: "stop" });
        expect(snapshot(bare), `${form.name} in ${mode}: remote unchanged`).toEqual(before);
      }
    }
    // A second run with the stored rules in place, in Bypass, is still asked (the rules were there for all but the first).
    expect(kit.opened.repos.permissionRules.byEnvironment(env().id).length).toBe(4);

    // "always" is a yes for this one call only: it pushes, and stores no rule.
    fake.load({ acceptKeys: ["PLACEHOLDER.p5.loop.key.not.real"], models: [{ id: "fake-model" }], turns: [calls({ name: "git_push", args: { force: true } }), say("pushed")] });
    const yes = await start("force push, yes", "bypass");
    expect(yes.outcome.status).toBe("needs_user");
    expect(run(["rev-parse", "feature/x"], bare).trim()).toBe(remoteSha);
    const answered = await kit.agent.run({ action: "answer", sessionId: yes.sessionId, text: "always" }, { onQuestion: "stop" });
    expect(answered.outcome.status).toBe("done");
    expect(run(["rev-parse", "feature/x"], bare).trim()).toBe(localSha);
    expect(kit.opened.repos.permissionRules.byEnvironment(env().id).length).toBe(4);
    console.log(`[p12] proof 2: 2 forms × 5 modes asked with consequences, no → remote byte for byte unchanged (${before.size} files), yes → ${localSha.slice(0, 7)} on the remote, 4 stored push rules did not cover it, "always" stored no rule`);
  }, 180_000);

  it("an ordinary push asks in every mode but Bypass and is refused in Plan", async () => {
    run(["switch", "-q", "-c", "feature/y"], work);
    writeFileSync(join(work, "y.txt"), "y\n");
    run(["add", "."], work);
    run(["commit", "-q", "-m", "y"], work);
    const seen: Record<string, string> = {};
    for (const mode of MODES) {
      fake.load({ acceptKeys: ["PLACEHOLDER.p5.loop.key.not.real"], models: [{ id: "fake-model" }], turns: [calls({ name: "git_push", args: {} }), say("ok")] });
      const events: StoredEvent[] = [];
      const r = await start(`push (${mode})`, mode, (e) => events.push(e));
      const answered = events.find((e) => e.type === "permission.answered")?.payload as { decision: string } | undefined;
      seen[mode] = events.some((e) => e.type === "permission.asked") ? "ask" : answered?.decision === "deny" ? "deny" : "allow";
      if (r.outcome.status === "needs_user") await kit.agent.run({ action: "answer", sessionId: r.sessionId, text: "no" }, { onQuestion: "stop" });
    }
    expect(seen).toEqual({ manual: "ask", accept_edits: "ask", plan: "deny", bypass: "allow", auto: "ask" });
  }, 120_000);
});

describe("P12 units", () => {
  it("parses porcelain v2 status with renames, untracked and unmerged files", () => {
    const raw = ["# branch.oid 1111111111111111111111111111111111111111", "# branch.head feature/a b", "# branch.upstream origin/feature/a b", "# branch.ab +2 -1", "1 .M N... 100644 100644 100644 aaaa bbbb src/app.ts", "2 R. N... 100644 100644 100644 aaaa bbbb R100 new name.ts", "old name.ts", "? notes/new file.md", "u UU N... 100644 100644 100644 100644 a b c conflict.txt", ""].join("\u0000");
    const st = parseStatus(raw);
    expect(st).toMatchObject({ head: "feature/a b", upstream: "origin/feature/a b", ahead: 2, behind: 1, detached: false });
    expect(st.files.map((f) => [f.path, f.staged, f.unstaged, f.untracked, f.conflicted, f.from ?? ""])).toEqual([
      ["src/app.ts", false, true, false, false, ""],
      ["new name.ts", true, false, false, false, "old name.ts"],
      ["notes/new file.md", false, true, true, false, ""],
      ["conflict.txt", false, true, false, true, ""],
    ]);
    expect(parseStatus("# branch.oid (initial)\u0000# branch.head main\u0000").oid).toBeNull();
  });

  it("maps remotes to GitHub repositories and hides credentials in a URL", () => {
    expect(githubRepoOf("https://github.com/upfork/cairn.git", "github.com")).toBe("upfork/cairn");
    expect(githubRepoOf("git@github.com:upfork/cairn.git", "github.com")).toBe("upfork/cairn");
    expect(githubRepoOf("ssh://git@github.com/upfork/cairn", "github.com")).toBe("upfork/cairn");
    expect(githubRepoOf("https://gitlab.com/upfork/cairn.git", "github.com")).toBeNull();
    expect(githubRepoOf("https://github.com.evil.example/upfork/cairn.git", "github.com")).toBeNull();
    expect(stripCredentials("https://user:PLACEHOLDER@github.com/a/b.git")).toBe("https://github.com/a/b.git");
  });

  it("gives the token to a push only for the GitHub origin, as a config header in the environment", () => {
    const web = new URL("https://github.com");
    const env = pushEnvFor(TOKEN, web, "https://github.com/upfork/cairn.git");
    expect(env["GIT_CONFIG_KEY_0"]).toBe("http.https://github.com/.extraheader");
    expect(Buffer.from(env["GIT_CONFIG_VALUE_0"]!.replace("AUTHORIZATION: basic ", ""), "base64").toString()).toBe(`x-access-token:${TOKEN}`);
    for (const other of ["https://github.com.evil.example/a/b.git", "http://github.com/a/b.git", "git@github.com:a/b.git", "C:\\repos\\remote.git", "https://gitlab.com/a/b.git"]) expect(pushEnvFor(TOKEN, web, other), other).toEqual({});
    expect(pushEnvFor(undefined, web, "https://github.com/a/b.git")).toEqual({});
  });
});
