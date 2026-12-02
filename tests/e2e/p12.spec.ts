/**
 * P12 — git and GitHub in the packaged app, against a local bare remote and the recorded GitHub stand-in (7312), with
 * every model reply from the scripted fake (7313). No real provider, GitHub account, token or network call: the token
 * is a made-up placeholder, the remote a bare repository in a temp folder, removed after.
 *
 *  1. Sign in to GitHub by the device flow (Settings), a scripted session in Auto mode: branch, edit, commit (not asked),
 *     push and open a pull request (both asked, answered yes), a second commit, push, update the pull request; then
 *     the person's own path in the Git tab: a diff, stage, commit, push, a new branch, the model's draft of a pull
 *     request; a forced push asked with its consequences and answered no; the home page's branch and PR. The bare
 *     remote holds exactly those commits; the stand-in received exactly the expected writes, and only expected reads.
 *  3. The token: after all of that, in no file under the data folder (database, logs), no event, no export and no
 *     request to the fake provider; present only in secure storage and in the Authorization header the stand-in got.
 *  5. Screenshots of every new surface in both themes under artifacts/p12/.
 * Idle memory with the pane never opened: no session, and one session on screen.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { exportSessionChatJsonl, exportSessionEventsJsonl, openAndMigrate } from "@cairn/db";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount, answerFolderDialog, calls, say, script } from "./live.js";
import { recordMetric } from "./metrics.js";
import { MiB, cairnProcesses } from "./proc.js";
import { INSTALLED_EXE } from "./paths.js";
import { GitHubStandin } from "./github-standin.js";

const OUT = "artifacts/p12";
const TOKEN = "PLACEHOLDER-gho-p12-e2e-marker-token-Vq3t-not-real";
const CLIENT_ID = "PLACEHOLDER-p12-e2e-client";
const REPO = "upfork-test/sample";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let standin: GitHubStandin | undefined;
const temp: string[] = [];

test.beforeAll(async () => {
  await fake.start(7313);
});
test.afterAll(async () => {
  await fake.stop();
});
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  await standin?.stop();
  standin = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  for (const d of temp.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

const git = (args: string[], cwd: string): string => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

function snapshot(dir: string, base = dir, out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) snapshot(p, base, out);
    else out.set(p.slice(base.length), createHash("sha256").update(readFileSync(p)).digest("hex"));
  }
  return out;
}

async function setTheme(app: CairnApp, page: Page, theme: "light" | "dark"): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
}

/** The surface in both themes, captured by Electron with transitions off (LESSONS P11.2–3). */
async function shoot(app: CairnApp, page: Page, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.evaluate(() => {
    const s = document.createElement("style");
    s.id = "p12-no-transitions";
    s.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}";
    document.head.append(s);
  });
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForTimeout(400);
    const png = await bounded(`capture ${name}`, 30_000, () =>
      app.evaluate(async (electron) => {
        type Win = { webContents: { getURL(): string; capturePage(): Promise<{ toPNG(): { toString(e: "base64"): string } }> } };
        const win = (electron as unknown as { BrowserWindow: { getAllWindows(): Win[] } }).BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
        return win ? (await win.webContents.capturePage()).toPNG().toString("base64") : undefined;
      }),
    );
    if (!png) throw new Error("no window to capture");
    writeFileSync(join(OUT, `${theme}-${name}.png`), Buffer.from(png, "base64"));
  }
  await setTheme(app, page, "light");
  await page.evaluate(() => document.getElementById("p12-no-transitions")?.remove());
}

async function idleMemory(): Promise<number> {
  return MiB(cairnProcesses(INSTALLED_EXE).reduce((n, p) => n + p.privateBytes, 0));
}

/** Private bytes per process role, for the PROGRESS table. */
function memoryByRole(): string {
  const by = new Map<string, number>();
  for (const p of cairnProcesses(INSTALLED_EXE)) by.set(p.role, (by.get(p.role) ?? 0) + p.privateBytes);
  return [...by].map(([r, b]) => `${r} ${MiB(b)}`).join(", ");
}

/** Waits for the run to stop working (the status leaves "working"). */
async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId("session-status")).not.toHaveAttribute("data-state", "working", { timeout: 60_000 });
}

/** Answers the permission question now on screen, after checking what it says. */
async function allow(page: Page, contains: string | RegExp): Promise<void> {
  const q = page.getByTestId("permission-question");
  await expect(q).toBeVisible({ timeout: 30_000 });
  await expect(q).toContainText(contains);
  await q.getByRole("button", { name: "Allow once" }).click();
  await expect(q).toHaveCount(0, { timeout: 30_000 });
}

test("P12: GitHub sign-in, a scripted session's commit, push and pull request, the person's own git, a forced push asked and refused, the home page", async () => {
  test.setTimeout(900_000);
  // ── The remote, the person's repository, the stand-in ──
  const root = mkdtempSync(join(tmpdir(), "cairn-e2e-p12-"));
  temp.push(root);
  const bare = join(root, "remote.git");
  const work = join(root, "sample");
  git(["init", "-q", "--bare", "-b", "main", bare], root);
  git(["init", "-q", "-b", "main", work], root);
  for (const [k, v] of [["user.email", "test@example.invalid"], ["user.name", "Test"], ["core.autocrlf", "false"], ["cairn.githubRepo", REPO]]) git(["config", k!, v!], work);
  writeFileSync(join(work, "README.md"), "# Sample\n");
  // An existing project (P13): with only a README the architecture gate would rightly treat it as new and empty.
  writeFileSync(join(work, "index.js"), 'console.log("sample");\n');
  git(["add", "."], work);
  git(["commit", "-q", "-m", "first"], work);
  git(["remote", "add", "origin", bare], work);
  git(["push", "-q", "-u", "origin", "main"], work);
  standin = new GitHubStandin({ clientId: CLIENT_ID, token: TOKEN, login: "upfork-tester", repos: { [REPO]: bare }, pendingPolls: 2, interval: 1 });
  await standin.start(7312);
  // The app reads where GitHub is from its environment (the core and main both; https or this machine only).
  process.env["CAIRN_GITHUB_WEB_URL"] = standin.webUrl;
  process.env["CAIRN_GITHUB_API_URL"] = standin.apiUrl;
  process.env["CAIRN_GITHUB_CLIENT_ID"] = CLIENT_ID;

  current = await launch();
  const { app, page, dataDir } = current;
  delete process.env["CAIRN_GITHUB_WEB_URL"];
  delete process.env["CAIRN_GITHUB_API_URL"];
  delete process.env["CAIRN_GITHUB_CLIENT_ID"];
  await page.waitForTimeout(60_000);
  const memIdle = await idleMemory();
  const memIdleRoles = memoryByRole();
  await addFakeAccount(page, fake);

  // ── Sign in to GitHub from Settings (device flow) ──
  await page.keyboard.press("Control+Comma");
  const settings = page.getByTestId("settings-dialog");
  await expect(settings).toBeVisible();
  await expect(page.getByTestId("settings-github-state")).toHaveText(/Not signed in/);
  await shoot(app, page, "01-settings-github-signed-out");
  await page.getByTestId("settings-github-signin").click();
  await expect(page.getByTestId("github-signin-code")).toHaveText(standin.userCode, { timeout: 20_000 });
  await shoot(app, page, "02-github-signin-code");
  await expect(page.getByTestId("github-signin-dialog")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("settings-github-state")).toHaveText(/Signed in as upfork-tester/);
  await shoot(app, page, "04-settings-github-signed-in");
  await settings.getByRole("button", { name: "Done" }).click();

  // ── A scripted session in Auto: branch, edit, commit (not asked), push and open a PR (asked) ──
  await answerFolderDialog(app, work);
  await page.getByTestId("empty-action").click();
  await expect(page.getByTestId("folder-picker")).toContainText("sample");
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-auto").click();
  script(fake, [
    calls({ name: "git_branch", args: { action: "create", name: "feature/greeting" } }),
    calls({ name: "write_file", args: { path: "greeting.txt", content: "hello\n" } }),
    calls({ name: "git_stage", args: { paths: ["greeting.txt"] } }),
    calls({ name: "git_commit", args: { message: "Add a greeting" } }),
    calls({ name: "git_push", args: {} }),
    calls({ name: "github_pr_open", args: { title: "Add a greeting", body: "Adds `greeting.txt` with a first greeting." } }),
    say("I added `greeting.txt` on `feature/greeting`, pushed it and opened pull request #1."),
  ]);
  await page.locator("#composer").fill("Add a greeting file on a new branch and open a pull request for it.");
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
  const sessionId = (await page.getByTestId("session").getAttribute("data-session"))!;
  await expect(page.getByTestId("permission-question")).toContainText("push feature/greeting to origin", { timeout: 60_000 });
  await shoot(app, page, "05-push-question");
  await allow(page, "push feature/greeting");
  await expect(page.getByTestId("permission-question")).toContainText("open a pull request", { timeout: 60_000 });
  await expect(page.getByTestId("permission-question")).toContainText("Title: Add a greeting");
  await expect(page.getByTestId("permission-question").getByRole("button", { name: "Always allow here" })).toHaveCount(0);
  await shoot(app, page, "06-pull-request-question");
  await allow(page, "open a pull request");
  await settled(page);
  await page.waitForTimeout(30_000);
  const memSession = await idleMemory();
  const memSessionRoles = memoryByRole();

  // ── A second commit, push, and the PR updated ──
  script(fake, [
    calls({ name: "write_file", args: { path: "greeting.txt", content: "hello, world\n" } }),
    calls({ name: "git_stage", args: { paths: ["greeting.txt"] } }),
    calls({ name: "git_commit", args: { message: "Say hello to the world" } }),
    calls({ name: "git_push", args: {} }),
    calls({ name: "github_pr_update", args: { body: "Adds `greeting.txt`, now greeting the whole world." } }),
    say("Pushed the second commit and updated the description of #1."),
  ]);
  await page.locator("#composer").fill("Greet the whole world and update the pull request.");
  await page.getByTestId("send-button").click();
  await allow(page, "push feature/greeting");
  await allow(page, "update the pull request of feature/greeting");
  await settled(page);
  await shoot(app, page, "07-session-timeline-git");

  // ── The Git tab: the pull request with its state, checks and commits ──
  await page.getByRole("button", { name: "Session details", exact: true }).click();
  await page.getByRole("tab", { name: "Changes" }).click();
  await page.getByTestId("changes-view").getByRole("radio", { name: "Git" }).click();
  await expect(page.getByTestId("git-tab")).toBeVisible();
  await expect(page.getByTestId("git-branch")).toHaveText("feature/greeting");
  await expect(page.getByTestId("git-pr-view")).toHaveAttribute("data-number", "1", { timeout: 20_000 });
  await expect(page.getByTestId("git-pr-checks")).toHaveAttribute("data-state", "done");
  await expect(page.getByTestId("git-pr-commits").locator("li")).toHaveCount(2);
  await shoot(app, page, "08-git-tab-pull-request");

  // ── The person's own path: a diff, stage, commit, push ──
  writeFileSync(join(work, "greeting.txt"), "hello, whole world\n");
  await page.getByRole("button", { name: "Read the repository again" }).click();
  await expect(page.getByTestId("git-changes").getByTestId("git-file")).toHaveCount(1);
  await page.getByTestId("git-changes").getByTestId("git-file").click();
  await expect(page.getByTestId("git-diff")).toContainText("hello, whole world");
  await shoot(app, page, "09-git-changes-diff");
  await page.getByTestId("git-changes-one").click();
  await expect(page.getByTestId("git-staged").getByTestId("git-file")).toHaveCount(1);
  await page.getByTestId("git-commit-message").fill("Greet the whole world, plainly");
  await shoot(app, page, "10-git-staged-commit");
  await page.getByTestId("git-commit").click();
  await expect(page.getByTestId("git-note")).toHaveAttribute("data-ok", "true");
  await expect(page.getByTestId("git-note")).toContainText("Committed");
  await expect(page.getByTestId("git-tracking")).toContainText("1 to push");
  await page.getByTestId("git-push").click();
  await expect(page.getByTestId("git-note")).toContainText("Pushed feature/greeting to origin.", { timeout: 30_000 });
  await expect(page.getByTestId("git-tracking")).toContainText("0 to push");
  await shoot(app, page, "11-git-pushed");

  // ── A new branch, a commit on it, and the model's draft of its pull request (not sent) ──
  await page.getByTestId("git-new-branch").click();
  await page.getByTestId("git-branch-name").fill("feature/other");
  await shoot(app, page, "12-new-branch-dialog");
  await page.getByTestId("git-new-branch-create").click();
  await expect(page.getByTestId("git-branch")).toHaveText("feature/other");
  writeFileSync(join(work, "other.txt"), "another file\n");
  await page.getByRole("button", { name: "Read the repository again" }).click();
  await page.getByTestId("git-changes-all").click();
  await page.getByTestId("git-commit-message").fill("Add another file");
  await page.getByTestId("git-commit").click();
  await expect(page.getByTestId("git-note")).toContainText("Committed");
  await expect(page.getByTestId("git-pr-none")).toContainText("not been pushed", { timeout: 20_000 });
  await shoot(app, page, "13-git-no-pull-request");
  script(fake, [say("Add another file\n\nAdds `other.txt`, a second file for the sample, so the branch has something of its own.")]);
  await page.getByTestId("git-pr-open").click();
  await expect(page.getByTestId("git-pr-title")).toHaveValue("Add another file", { timeout: 30_000 });
  await expect(page.getByTestId("git-pr-body")).toHaveValue(/Adds `other.txt`/);
  await expect(page.getByTestId("git-pr-base")).toHaveValue("main");
  await shoot(app, page, "14-pull-request-draft");
  await page.getByTestId("git-pr-dialog").getByRole("button", { name: "Cancel" }).click();
  // Back to the PR's branch through the branch picker.
  await page.getByTestId("git-branch-picker").click();
  await page.getByRole("option", { name: "feature/greeting" }).click();
  await expect(page.getByTestId("git-branch")).toHaveText("feature/greeting");

  // ── A forced push: asked with its consequences, no "always", answered no; the remote is unchanged ──
  writeFileSync(join(work, "greeting.txt"), "hello, whole world (amended)\n");
  git(["commit", "-q", "-a", "--amend", "-m", "Greet the whole world, plainly (amended)"], work);
  const remoteBefore = snapshot(bare);
  script(fake, [calls({ name: "git_push", args: { force: true } }), say("I did not force-push.")]);
  await page.locator("#composer").fill("Force-push the amended commit.");
  await page.getByTestId("send-button").click();
  const q = page.getByTestId("permission-question");
  await expect(q.getByTestId("permission-consequence")).toContainText("Commits pushed there by anyone else since your last fetch are lost. It cannot be undone from here.", { timeout: 60_000 });
  await expect(q.getByRole("button", { name: /Always allow/ })).toHaveCount(0);
  await expect(q.getByTestId("permission-allow")).toHaveText("Yes, run it");
  await shoot(app, page, "15-force-push-question");
  await q.getByRole("button", { name: "Deny" }).click();
  await settled(page);
  expect(snapshot(bare)).toEqual(remoteBefore);

  // ── The Bypass dialog's words for what stays on ──
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-bypass").click();
  await expect(page.getByTestId("bypass-on")).toContainText("Wiping a whole disk or a drive root is always refused");
  await expect(page.getByTestId("bypass-on")).toContainText("a push that rewrites history");
  await shoot(app, page, "16-bypass-dialog");
  await page.getByTestId("bypass-dialog").getByRole("button", { name: "Keep Auto" }).click();

  // ── The project's home page: branch, state and pull request ──
  await page.getByTestId("home-button").first().click();
  await expect(page.getByTestId("home-page")).toBeVisible();
  await expect(page.getByTestId("home-branch")).toContainText("feature/greeting");
  await expect(page.getByTestId("home-pr")).toHaveAttribute("data-state", "open", { timeout: 20_000 });
  await expect(page.getByTestId("home-pr")).toContainText("#1 Add a greeting");
  await shoot(app, page, "17-home-branch-and-pull-request");

  // After everything above (Git tab, dialogs, home page), for the record: not P11's measuring point.
  await page.waitForTimeout(30_000);
  const memAfterAll = await idleMemory();
  const memAfterAllRoles = memoryByRole();

  // ── Proof 1: the remote holds exactly those commits ──
  expect(git(["for-each-ref", "--format=%(refname)", "refs/heads"], bare).trim().split("\n").sort()).toEqual(["refs/heads/feature/greeting", "refs/heads/main"]);
  expect(git(["log", "--format=%s", "feature/greeting"], bare).trim().split("\n")).toEqual(["Greet the whole world, plainly", "Say hello to the world", "Add a greeting", "first"]);
  expect(git(["log", "--format=%s", "main"], bare).trim().split("\n")).toEqual(["first"]);

  // The stand-in: exactly these writes, with these bodies; every other call a read of the four read endpoints.
  const writes = standin.requests.filter((r) => r.method !== "GET");
  expect(writes.map((r) => `${r.method} ${r.path}`)).toEqual([
    "POST /login/device/code",
    "POST /login/oauth/access_token",
    "POST /login/oauth/access_token",
    "POST /login/oauth/access_token",
    `POST /api/repos/${REPO}/pulls`,
    `PATCH /api/repos/${REPO}/pulls/1`,
  ]);
  expect(JSON.parse(writes[4]!.body)).toEqual({ head: "feature/greeting", base: "main", title: "Add a greeting", body: "Adds `greeting.txt` with a first greeting." });
  expect(JSON.parse(writes[5]!.body)).toEqual({ body: "Adds `greeting.txt`, now greeting the whole world." });
  const reads = standin.requests.filter((r) => r.method === "GET").map((r) => r.path.replace(/[0-9a-f]{40}/, "<sha>").replace(/head=[^&]+/, "head=<branch>"));
  const allowedReads = new Set(["/api/user", `/api/repos/${REPO}/pulls?state=all&head=<branch>&per_page=10`, `/api/repos/${REPO}/pulls/1`, `/api/repos/${REPO}/commits/<sha>/check-runs?per_page=100`]);
  expect(reads.filter((p) => !allowedReads.has(p))).toEqual([]);
  expect(standin.pulls.map((p) => ({ number: p.number, head: p.head, base: p.base, title: p.title, state: p.state }))).toEqual([{ number: 1, head: "feature/greeting", base: "main", title: "Add a greeting", state: "open" }]);

  // ── Proof 3: the token only in secure storage and in the Authorization header ──
  const evRaw = (await page.evaluate(async (id) => (await window.cairn.sessions.op({ op: "read", sessionId: id })) as unknown, sessionId)) as { ok: boolean; result: { events: unknown[] } };
  expect(evRaw.ok).toBe(true);
  expect(JSON.stringify(evRaw.result.events)).not.toContain(TOKEN);
  const api = standin.requests.filter((r) => r.path.startsWith("/api/"));
  expect(api.length).toBeGreaterThan(0);
  expect(api.every((r) => r.authorization === `Bearer ${TOKEN}`)).toBe(true);
  expect(standin.requests.some((r) => r.body.includes(TOKEN) || r.otherHeaders.includes(TOKEN) || r.path.includes(TOKEN))).toBe(false);
  expect(JSON.stringify(fake.requests)).not.toContain(TOKEN);
  await closeApp(app);
  current = undefined;
  const found: string[] = [];
  const scan = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) scan(p);
      else if (readFileSync(p).includes(Buffer.from(TOKEN, "utf8"))) found.push(p);
    }
  };
  scan(dataDir);
  expect(found, "files under the data folder holding the token").toEqual([]);
  const opened = openAndMigrate(join(dataDir, "cairn.db"));
  try {
    expect(exportSessionEventsJsonl(opened.db, sessionId)).not.toContain(TOKEN);
    expect(exportSessionChatJsonl(opened.db, sessionId)).not.toContain(TOKEN);
    // Present in secure storage: one row by name, its value ciphertext.
    expect(opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM secrets WHERE name = 'github:token'")?.n).toBe(1);
  } finally {
    opened.db.close();
  }
  expect(git(["config", "--list", "--local"], work)).not.toContain(TOKEN);

  recordMetric("p12.memory.idle.no-session.MiB", memIdle);
  recordMetric("p12.memory.idle.one-session.MiB", memSession);
  recordMetric("p12.memory.idle.after-all.MiB", memAfterAll);
  console.log(`[p12] memory by role: no session {${memIdleRoles}}; one session {${memSessionRoles}}; after all {${memAfterAllRoles}} (${memAfterAll} MiB)`);
  console.log(`[p12] memory idle, pane never opened: no session ${memIdle.toFixed(1)} MiB, one session ${memSession.toFixed(1)} MiB; stand-in: ${writes.length} writes as expected, ${reads.length} reads all of the 4 read endpoints; token in 0 files under the data folder`);
});
