/**
 * P11 proofs on the packaged app (brief §12 P11): environments and worktrees.
 *
 * One person's path, end to end, every model reply from the scripted fake on 7313 (no network, no real key; the
 * variable's value is a made-up placeholder): make an environment with two folders (a git repository with the Worktree
 * tick, a plain folder whose tick is refused with its reason) and a variable; run a scripted session in it that edits
 * a file and runs a command that uses the variable; see the change only in the worktree; open the environment's browser
 * so it has storage; remove the environment after reading the plain list of what goes and what stays. Then, from
 * outside the app: no worktree left (git's list and the disk), no browser storage of that environment, no variable in
 * secure storage, the person's folders byte for byte, and the value in no log, event, export or request the fake got.
 * Every new surface is captured in both themes (artifacts/p11/).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer as httpServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { exportSessionChatJsonl, exportSessionEventsJsonl, openAndMigrate } from "@cairn/db";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, logText, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount, answerFolderDialog, calls, say, script } from "./live.js";
import { recordMetric } from "./metrics.js";
import { MiB, cairnProcesses } from "./proc.js";
import { INSTALLED_EXE } from "./paths.js";

const OUT = "artifacts/p11";
const MARKER = "placeholder-p11-e2e-marker-Zq8w-not-a-secret";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let server: Server | undefined;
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
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  for (const d of temp.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temp.push(d);
  return d;
}

const git = (args: string[], cwd: string): string => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

function makeRepo(): string {
  const repo = tempDir("cairn-e2e-p11-repo-");
  git(["init", "-q", "-b", "main"], repo);
  git(["config", "user.email", "test@example.invalid"], repo);
  git(["config", "user.name", "Test"], repo);
  git(["config", "core.autocrlf", "false"], repo);
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "greeting.ts"), 'export const greeting = "Hello";\n');
  writeFileSync(join(repo, "show.js"), 'const v = process.env.DEMO_TOKEN ?? "";\nconsole.log("raw:" + v);\nconsole.log("sha:" + require("crypto").createHash("sha256").update(v).digest("hex"));\n');
  git(["add", "."], repo);
  git(["commit", "-q", "-m", "first"], repo);
  return repo;
}

function snapshot(dir: string, base = dir, out = new Map<string, string>()): Map<string, string> {
  for (const name of readdirSync(dir)) {
    if (name === ".git") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) snapshot(p, base, out);
    else out.set(p.slice(base.length), createHash("sha256").update(readFileSync(p)).digest("hex"));
  }
  return out;
}

/** A page on 7311 that writes a cookie and local storage, so the environment's browser has something to clear. */
function startStoragePage(): Promise<void> {
  return new Promise((resolve) => {
    server = httpServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": "p11=kept; Max-Age=86400; Path=/" });
      res.end('<!doctype html><title>Storage</title><h1>Storage page</h1><script>localStorage.setItem("p11", "kept")</script>');
    });
    server.listen(7311, "127.0.0.1", () => resolve());
  });
}

async function setTheme(app: CairnApp, page: Page, theme: "light" | "dark"): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
}

/** The surface in both themes: light first, then dark, then back to light. */
async function shoot(app: CairnApp, page: Page, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  // A window that is not being painted (covered by other windows) does not advance CSS transitions, so a theme switch
  // leaves colour transitions half-way in the capture (LESSONS P11). Transitions are off while the shots are taken.
  await page.evaluate(() => {
    const s = document.createElement("style");
    s.id = "p11-no-transitions";
    s.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}";
    document.head.append(s);
  });
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForTimeout(400);
    // Electron's own capture of the window (as P10's capture()): Playwright's page.screenshot can wait forever for a
    // frame when the window is not being painted (LESSONS P11).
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
  await page.evaluate(() => document.getElementById("p11-no-transitions")?.remove());
}

type Ev = { seq: number; type: string; payload: Record<string, unknown> };
async function events(page: Page, sessionId: string): Promise<Ev[]> {
  const r = (await page.evaluate(async (id) => (await window.cairn.sessions.op({ op: "read", sessionId: id })) as unknown, sessionId)) as { ok: boolean; result: { events: Ev[] } };
  expect(r.ok).toBe(true);
  return r.result.events;
}

async function idleMemory(): Promise<number> {
  return MiB(cairnProcesses(INSTALLED_EXE).reduce((n, p) => n + p.privateBytes, 0));
}

test("P11: an environment with two folders and a variable, a worktree, a scripted session in it, the change only in the worktree, and its removal leaving nothing behind", async () => {
  test.setTimeout(600_000);
  const repo = makeRepo();
  const docs = tempDir("cairn-e2e-p11-docs-");
  writeFileSync(join(docs, "notes.md"), "# Notes\n\nKept by the person.\n");
  const repoBefore = snapshot(repo);
  const docsBefore = snapshot(docs);
  const headBefore = git(["rev-parse", "HEAD"], repo).trim();

  current = await launch();
  const { app, page, dataDir } = current;
  // Idle memory with the pane never opened and no session (P10's measurement: 60 s after the window is usable).
  await page.waitForTimeout(60_000);
  const memIdle = await idleMemory();
  await addFakeAccount(page, fake);

  // ── The Environments page, empty ──
  await page.getByTestId("environments-button").click();
  await expect(page.getByTestId("environments-page")).toBeVisible();
  await shoot(app, page, "01-environments-empty");

  // ── A new environment: name, two folders, a variable ──
  await page.getByTestId("environment-new").click();
  await expect(page.getByTestId("environment-editor")).toBeVisible();
  await expect(page.getByTestId("environment-runs-in")).toHaveText(/This computer/);
  await answerFolderDialog(app, repo);
  await page.getByTestId("environment-add-folder").click();
  await expect(page.getByTestId("environment-folder")).toHaveCount(1);
  await answerFolderDialog(app, docs);
  await page.getByTestId("environment-add-folder").click();
  await expect(page.getByTestId("environment-folder")).toHaveCount(2);
  await page.getByTestId("environment-name-input").fill("Greeting site");
  const repoRow = page.getByTestId("environment-folder").nth(0);
  const docsRow = page.getByTestId("environment-folder").nth(1);
  // The plain folder cannot be ticked, and says why.
  await expect(docsRow.getByTestId("worktree-tick")).toBeDisabled();
  await expect(docsRow.getByTestId("worktree-why")).toHaveText(/not a git repository/);
  await repoRow.getByTestId("worktree-tick").click();
  await expect(repoRow.getByTestId("worktree-tick")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("variable-add").click();
  await page.getByTestId("variable-name-input").fill("DEMO_TOKEN");
  await page.getByTestId("variable-value-input").fill(MARKER);
  await shoot(app, page, "02-new-environment-folders-and-variable");
  await page.getByTestId("variable-add-confirm").click();
  await expect(page.getByTestId("variable-row")).toHaveCount(1);
  await expect(page.getByTestId("variable-value")).not.toContainText(MARKER);
  await page.getByTestId("environment-save").click();
  await expect(page.getByTestId("environments-page")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("environment-row")).toHaveCount(1);
  await shoot(app, page, "03-environments-list");
  // Search.
  await page.getByTestId("environment-search").fill("nothing like it");
  await expect(page.getByTestId("environment-row")).toHaveCount(0);
  await page.getByTestId("environment-search").fill("greeting");
  await expect(page.getByTestId("environment-row")).toHaveCount(1);
  const environmentId = (await page.getByTestId("environment-row").getAttribute("data-environment"))!;

  // ── Edit it: the value hidden, then shown on request ──
  await page.getByTestId("environment-row").click();
  await expect(page.getByTestId("environment-editor")).toBeVisible();
  await expect(page.getByTestId("variable-value")).toHaveText("••••••••");
  await shoot(app, page, "04-environment-editor-value-hidden");
  await page.getByTestId("variable-reveal").click();
  await expect(page.getByTestId("variable-value")).toHaveText(MARKER);
  await shoot(app, page, "05-environment-editor-value-shown");
  await page.getByTestId("variable-reveal").click();
  await expect(page.getByTestId("variable-value")).toHaveText("••••••••");

  // ── A session in it, picked from the composer's environment picker ──
  await page.getByTestId("environment-start").click();
  await expect(page.getByTestId("folder-picker")).toContainText("Greeting site");
  await page.getByTestId("folder-picker").click();
  await expect(page.getByTestId("environment-option")).toHaveCount(1);
  await shoot(app, page, "06-composer-environment-picker");
  await page.keyboard.press("Escape");
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-bypass").click();
  await page.getByTestId("bypass-dialog").getByRole("button", { name: "Switch to Bypass" }).click();
  script(fake, [
    calls({ name: "edit_file", args: { path: "src/greeting.ts", old: '"Hello"', new: '"Hello, world"' } }),
    calls({ name: "run_command", args: { command: "node show.js" } }),
    say("I changed the greeting in `src/greeting.ts` and ran `show.js`, which read the token."),
  ]);
  await page.locator("#composer").fill("Make the greeting say Hello, world and check the token is set.");
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
  const sessionId = (await page.getByTestId("session").getAttribute("data-session"))!;
  await expect(page.getByTestId("proof-card").last()).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId("session-status")).not.toHaveAttribute("data-state", "working", { timeout: 30_000 });
  await shoot(app, page, "07-session-in-worktree");

  // The change is only in the worktree; the person's checkout is as it was.
  const ev = await events(page, sessionId);
  const created = ev[0]!.payload as { folders: string[]; worktrees: { source: string; path: string; branch: string }[] };
  expect(created.worktrees).toHaveLength(1);
  const wt = created.worktrees[0]!;
  expect(wt.source.toLowerCase()).toBe(repo.toLowerCase());
  expect(wt.branch).toMatch(/^cairn\/make-the-greeting-say-hello-[0-9a-z]{6}$/);
  expect(created.folders.map((f) => f.toLowerCase())).toEqual([wt.path.toLowerCase(), docs.toLowerCase()]);
  expect(wt.path.toLowerCase().startsWith(join(dataDir, "worktrees").toLowerCase())).toBe(true);
  expect(readFileSync(join(wt.path, "src", "greeting.ts"), "utf8")).toBe('export const greeting = "Hello, world";\n');
  expect(snapshot(repo)).toEqual(repoBefore);
  expect(git(["status", "--porcelain"], repo).trim()).toBe("");
  expect(git(["rev-parse", "HEAD"], repo).trim()).toBe(headBefore);
  // The command received the variable (it printed the value's hash) and the log shows it hidden.
  const sha = createHash("sha256").update(MARKER).digest("hex");
  const all = JSON.stringify(ev);
  expect(all).toContain(`sha:${sha}`);
  expect(all).toContain("raw:[value of DEMO_TOKEN hidden]");
  expect(all.includes(MARKER)).toBe(false);
  // Idle memory with one session on screen, the pane never opened.
  await page.waitForTimeout(30_000);
  const memSession = await idleMemory();

  // ── Its browser gets storage, then the environment is removed ──
  await startStoragePage();
  await page.getByRole("button", { name: "Session details", exact: true }).click();
  await page.getByRole("tab", { name: "Browser" }).click();
  await expect(page.getByTestId("browser-tab")).toBeVisible();
  await page.getByTestId("browser-address").fill("http://127.0.0.1:7311/");
  await page.getByTestId("browser-address").press("Enter");
  await expect
    .poll(
      () =>
        app.evaluate(async (electron, id) => {
          type Ses = { cookies: { get(f: object): Promise<{ name: string }[]> }; flushStorageData(): void };
          const s = (electron as unknown as { session: { fromPartition(p: string): Ses } }).session.fromPartition(`persist:env-${id}`);
          s.flushStorageData();
          return (await s.cookies.get({})).map((c) => c.name).join(",");
        }, environmentId),
      { timeout: 20_000 },
    )
    .toBe("p11");
  const partitionsRoot = join(dataDir, "Partitions");
  const partitionDir = () => (existsSync(partitionsRoot) ? readdirSync(partitionsRoot).find((n) => n.toLowerCase() === `env-${environmentId}`.toLowerCase()) : undefined);
  await expect.poll(partitionDir, { timeout: 10_000 }).toBeTruthy();

  // The pane is a native view a window capture does not hold (P10's capture() composites it): the panel shows Changes.
  await page.getByRole("tab", { name: "Changes" }).click();
  await page.getByTestId("environments-button").click();
  await page.getByTestId("environment-row").click();
  await expect(page.getByTestId("environment-worktrees")).toBeVisible();
  await expect(page.getByTestId("worktree-row")).toHaveCount(1);
  await shoot(app, page, "08-environment-editor-worktrees");
  await page.getByTestId("environment-remove").click();
  const dialog = page.getByTestId("environment-remove-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("removal-goes")).toContainText("1 variable (DEMO_TOKEN), removed from secure storage.");
  await expect(page.getByTestId("removal-goes")).toContainText("1 uncommitted change in it will be lost.");
  await expect(page.getByTestId("removal-goes")).toContainText("Its browser: the pages' cookies, storage and cache.");
  await expect(page.getByTestId("removal-stays")).toContainText(`Your folder ${repo}: nothing in it is deleted or changed.`);
  await expect(page.getByTestId("removal-stays")).toContainText(`Your folder ${docs}: nothing in it is deleted or changed.`);
  await shoot(app, page, "09-remove-environment-question");
  await page.getByTestId("environment-remove-confirm").click();
  await expect(page.getByTestId("environments-page")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("environment-row")).toHaveCount(0);

  // Nothing of it left, seen from outside the app.
  expect(existsSync(wt.path)).toBe(false);
  expect(git(["worktree", "list", "--porcelain"], repo).match(/^worktree /gm)).toHaveLength(1);
  expect(git(["branch", "--list", "cairn/*"], repo).trim()).toBe("");
  expect(snapshot(repo)).toEqual(repoBefore);
  expect(snapshot(docs)).toEqual(docsBefore);
  expect(git(["rev-parse", "HEAD"], repo).trim()).toBe(headBefore);
  const panesLeft = await app.evaluate((electron) => {
    type Wc = { isDestroyed(): boolean; session: unknown };
    const e = electron as unknown as { webContents: { getAllWebContents(): Wc[] }; session: { defaultSession: unknown } };
    return e.webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.session !== e.session.defaultSession).length;
  });
  expect(panesLeft).toBe(0);
  // The session stays, with its history; its browser tab says the browser went with the environment.
  await page.getByTestId("session-row").first().click();
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", sessionId);
  await page.getByRole("button", { name: "Session details", exact: true }).click();
  await page.getByRole("tab", { name: "Browser" }).click();
  await expect(page.getByText("This session's environment was removed, and its browser with it.")).toBeVisible();
  expect(existsSync(wt.path)).toBe(false);
  await shoot(app, page, "10-session-after-removal");
  const partitionNow = partitionDir();
  await closeApp(app);
  current = undefined;

  // Browser storage: the folder is gone now, or listed and gone at the next start (Chromium may hold a file).
  let relaunched = false;
  if (partitionNow && existsSync(join(partitionsRoot, partitionNow))) {
    expect(JSON.parse(readFileSync(join(dataDir, "pending-partition-removals.json"), "utf8"))).toContain(join(partitionsRoot, partitionNow));
    current = await launch([], dataDir);
    await closeApp(current.app);
    current = undefined;
    relaunched = true;
  }
  expect(partitionDir()).toBeUndefined();

  // Secure storage, the database file, every log, the exports and the fake's requests: no value, no variable row.
  const opened = openAndMigrate(join(dataDir, "cairn.db"));
  try {
    expect(opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM secrets WHERE name LIKE ?", `env:${environmentId}:%`)?.n).toBe(0);
    expect(opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM environment_variables")?.n).toBe(0);
    expect(opened.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM worktrees")?.n).toBe(0);
    expect(exportSessionEventsJsonl(opened.db, sessionId).includes(MARKER)).toBe(false);
    expect(exportSessionChatJsonl(opened.db, sessionId).includes(MARKER)).toBe(false);
    opened.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    opened.db.close();
  }
  const needle = Buffer.from(MARKER, "utf8");
  const files = readdirSync(dataDir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => join(d.parentPath, d.name));
  const holding = files.filter((f) => !f.includes(`${join(dataDir, "Partitions")}`) && readFileSync(f).includes(needle));
  expect(holding).toEqual([]);
  expect(logText(dataDir).includes(MARKER)).toBe(false);
  expect(fake.requests.some((r) => r.body.includes(MARKER))).toBe(false);
  expect(fake.requests.some((r) => r.body.includes(`sha:${sha}`))).toBe(true);

  recordMetric("p11.idleMemory", { noSessionPaneNeverOpened: memIdle, oneSessionPaneNeverOpened: memSession, relaunchedForPartition: relaunched, filesSearched: files.length });
});
