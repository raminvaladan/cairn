import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { closeApp, expectCleanMachine, launch, logLines, type Launched } from "./app.js";
import { answerFolderDialog, FAKE_KEY, say, script } from "./live.js";
import { UpForkFake } from "./upfork-fake.js";
import { PORTABLE } from "./paths.js";

const fake = new FakeProvider({ script: {} });
const upfork = new UpForkFake();
const proof = "Your first local-provider task completed.";
const out = "artifacts/p17";
let running: Launched | undefined;
let sandbox: string;

test.beforeAll(async () => {
  await upfork.start(7312);
  await fake.start(7313);
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7312";
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/api/cairn/v1/config";
  mkdirSync(out, { recursive: true });
});

test.afterAll(async () => {
  await fake.stop();
  await upfork.stop();
});

test.beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "cairn-e2e-p17-"));
  upfork.log.length = 0;
  upfork.minimumVersion = "0.0.0";
});

test.afterEach(async () => {
  if (running) await closeApp(running.app);
  running = undefined;
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
});

test("first task uses only the chosen provider and remembers a private project", async () => {
  const profile = join(sandbox, "profile");
  mkdirSync(profile);
  running = await launch([], profile, { verifyProjectChoice: true });
  const { app, page } = running;
  const welcome = page.getByTestId("first-run");
  await expect(welcome).toBeVisible();
  await expect(welcome.getByRole("button", { name: "Sign in to UpFork" })).toBeVisible();
  await expect(welcome.getByRole("button", { name: "Skip setup" })).toBeVisible();
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = "light"; });
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("light");
  await page.screenshot({ path: join(out, "light-first-run.png"), animations: "disabled" });
  await welcome.getByRole("button", { name: "Connection settings" }).click();
  await expect(page.getByRole("dialog").getByText("Proxy", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  script(fake, [say(proof)]);
  await welcome.getByTestId("first-run-add-key").click();
  await welcome.getByRole("radio", { name: "Another (OpenAI-compatible)" }).click();
  await welcome.getByTestId("setting-add-base").fill(fake.baseUrl);
  await welcome.getByTestId("setting-add-key-input").fill("PLACEHOLDER-rejected-by-fake");
  await welcome.getByTestId("setting-add-key-save").click();
  await expect(welcome.getByRole("alert")).toBeVisible();
  await welcome.getByTestId("setting-add-key-input").fill(FAKE_KEY);
  await welcome.getByTestId("setting-add-key-save").click();
  await expect(welcome.getByTestId("setting-add-key-form")).toBeHidden();
  await welcome.getByRole("button", { name: "Test connection" }).click();
  await expect(welcome.getByRole("status")).toBeVisible();

  await answerFolderDialog(app, sandbox);
  await welcome.getByRole("button", { name: "New project…" }).click();
  const create = page.getByTestId("project-create");
  await create.getByRole("textbox", { name: "Project name" }).fill("First project");
  await create.getByRole("button", { name: "Create project" }).click();
  const ask = page.getByTestId("project-lessons");
  await expect(ask.getByRole("heading", { name: "Keep lessons from this project?" })).toBeVisible();
  await expect(ask.getByRole("button", { name: "Yes, keep lessons" })).toBeFocused();
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = "dark"; });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
  await page.screenshot({ path: join(out, "dark-keep-lessons.png"), animations: "disabled" });
  await ask.getByRole("button", { name: "No, this project is private" }).click();
  const repository = join(sandbox, "First project", "First project");
  await expect(page.getByTestId("first-run")).toBeHidden();
  expect(existsSync(join(repository, ".git"))).toBe(true);
  expect(existsSync(join(sandbox, "First project", ".git"))).toBe(false);
  expect(readFileSync(join(repository, ".gitignore"), "utf8")).toContain(".env");
  await expect(page.locator("#composer")).toBeEditable();
  await page.locator("#composer").fill("Tell me the first-run proof.");
  await page.getByTestId("send-button").click();
  await expect(page.getByText(proof, { exact: true })).toBeVisible({ timeout: 30000 });
  const requests = fake.requests.filter((request) => request.method === "POST");
  expect(requests).toHaveLength(1);
  expect(requests[0]?.body).toContain("Private project folders");
  const privateProject = await page.evaluate(async () => {
    const list = await window.cairn.sessions.op({ op: "environments" });
    const account = await window.cairn.sessions.op({ op: "upfork.account" });
    if (!list.ok || list.result.op !== "environments" || !account.ok || account.result.op !== "upfork.account") throw new Error("Could not read project settings");
    return { id: list.result.environments.find((e) => e.name === "First project")?.id, off: account.result.knowledge.lessonsOffProjects };
  });
  expect(privateProject.id).toBeTruthy();
  expect(privateProject.off).toContain(privateProject.id);
  expect(upfork.log).toEqual([]);
  await closeApp(app);
  running = await launch([], profile, { verifyProjectChoice: true });
  await answerFolderDialog(running.app, repository);
  await running.page.keyboard.press("Control+k");
  await running.page.getByText("Open a folder…", { exact: true }).click();
  await expect(running.page.getByTestId("folder-picker")).toContainText("First project");
  await expect(running.page.getByTestId("project-lessons")).toBeHidden();
  expect(upfork.log).toEqual([]);
});

test("optional sign-in shows the account sharing choice in first run", async () => {
  const profile = join(sandbox, "profile");
  mkdirSync(profile);
  running = await launch([], profile, { verifyProjectChoice: true });
  const { app, page } = running;
  await app.evaluate((electron) => {
    const state = globalThis as unknown as { p17Browser?: string };
    const shell = (electron as unknown as { shell: { openExternal: (url: string) => Promise<void> } }).shell;
    shell.openExternal = async (url) => { state.p17Browser = url; };
  });
  await page.getByTestId("first-run").getByRole("button", { name: "Sign in to UpFork" }).click();
  const browserUrl = () => app.evaluate(() => (globalThis as unknown as { p17Browser?: string }).p17Browser ?? "");
  await expect.poll(browserUrl).toContain("/oauth/authorize?");
  expect((await fetch(upfork.consent(await browserUrl()))).status).toBe(200);
  const question = page.getByTestId("sharing-question");
  await expect(question).toBeVisible();
  await question.getByRole("radio", { name: /Don't share/ }).click();
  await question.getByRole("button", { name: "Save my choice" }).click();
  await expect(question).toBeHidden();
  await expect(page.getByTestId("first-run").getByText("Signed in to UpFork", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Skip setup" }).click();
  await expect(page.getByTestId("first-run")).toBeHidden();
  expect(upfork.sharing.enabled).toBe(false);
  expect(upfork.sharing.changedAt).toBeTruthy();
});

test("the first folder question closes a mode picker opened while selecting the folder", async () => {
  const profile = join(sandbox, "profile");
  const project = join(sandbox, "existing project");
  mkdirSync(profile);
  mkdirSync(project);
  running = await launch([], profile, { verifyProjectChoice: true });
  const { app, page } = running;
  await app.evaluate((electron, folder) => {
    const state = globalThis as unknown as { finishFolderPick?: () => void };
    const dialog = (electron as unknown as { dialog: { showOpenDialog: unknown } }).dialog;
    dialog.showOpenDialog = () => new Promise((resolve) => {
      state.finishFolderPick = () => resolve({ canceled: false, filePaths: [folder] });
    });
  }, project);
  await page.getByTestId("empty-action").click();
  const folderPickPending = () => app.evaluate(() => typeof (globalThis as unknown as { finishFolderPick?: () => void }).finishFolderPick === "function");
  await expect.poll(folderPickPending).toBe(true);
  await page.getByTestId("mode-picker").click();
  await expect(page.getByTestId("mode-option-bypass")).toBeVisible();
  await app.evaluate(() => (globalThis as unknown as { finishFolderPick: () => void }).finishFolderPick());
  const question = page.getByTestId("project-lessons");
  await expect(question).toBeVisible();
  await expect(page.getByTestId("mode-option-bypass")).toBeHidden();
  await expect(question.getByRole("button", { name: "Yes, keep lessons" })).toBeFocused();
  await question.getByRole("button", { name: "Yes, keep lessons" }).click();
  await expect(page.getByTestId("folder-picker")).toContainText("existing project");
  await page.getByTestId("mode-picker").click();
  await expect(page.getByTestId("mode-option-bypass")).toBeVisible();
});

test("a draft keeps the same composer and its text when the chosen folder arrives", async () => {
  const project = join(sandbox, "draft project");
  mkdirSync(project);
  running = await launch([], join(sandbox, "profile"), { verifyProjectChoice: true });
  const { app, page } = running;
  const beforePick = await page.evaluate((folder) => window.cairn.sessions.op({ op: "folder.probe", path: folder }), project);
  expect(beforePick).toMatchObject({ ok: false, error: expect.stringContaining("system folder dialog") });
  const startBeforePick = await page.evaluate((folder) => window.cairn.sessions.run({
    action: "start", title: "Fixture", model: { accountId: "fixture-account", modelKey: "fixture-model" },
    folders: [folder], mode: "manual", text: "This is a fixture.",
  }), project);
  expect(startBeforePick).toMatchObject({ ok: false, error: expect.stringContaining("system folder dialog") });
  const unknownPane = await page.evaluate(() => window.cairn.browser.state("fixture-environment"));
  expect(unknownPane).toMatchObject({ ok: false, error: "This browser's environment is unavailable." });
  await answerFolderDialog(app, project);
  const composer = page.locator("#composer");
  await composer.fill("Keep this draft\nمتن پیش‌نویس");
  const original = await composer.elementHandle();
  await page.getByTestId("empty-action").click();
  const question = page.getByTestId("project-lessons");
  await question.getByRole("button", { name: "Yes, keep lessons" }).click();
  await expect(page.getByTestId("folder-picker")).toContainText("draft project");
  expect(await original?.evaluate((element) => element === document.querySelector("#composer"))).toBe(true);
  await expect(composer).toHaveValue("Keep this draft\nمتن پیش‌نویس");
  await expect(composer).toBeFocused();
});

test("the minimum version blocks UpFork sign-in and leaves local setup available", async () => {
  upfork.minimumVersion = "99.0.0";
  const profile = join(sandbox, "profile");
  mkdirSync(profile);
  running = await launch([], profile, { verifyProjectChoice: true });
  const { page } = running;
  await page.getByTestId("first-run").getByRole("button", { name: "Sign in to UpFork" }).click();
  await expect(page.getByText(/older than the oldest UpFork still supports \(99\.0\.0\)/)).toBeVisible();
  await expect(page.getByTestId("upfork-signin-dialog")).toBeHidden();
  await expect(page.getByTestId("first-run-add-key")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Skip setup" })).toBeEnabled();
});

test("the portable launcher opens a separate profile beside itself", async () => {
  await expectCleanMachine();
  const exe = join(sandbox, "Cairn Code Portable.exe");
  copyFileSync(PORTABLE, exe);
  const profile = join(sandbox, "Cairn Code Data");
  const scratch = join(sandbox, "scratch");
  mkdirSync(scratch);
  // The NSIS launcher runs a GUI child. Use Cairn's own first-ping log as the readiness signal.
  const child = spawn(exe, [], { env: { ...process.env, TEMP: scratch, TMP: scratch }, stdio: "ignore" });
  let appPid: number | undefined;
  try {
    await expect.poll(() => {
      const found = logLines(profile, "main").find((line) => line["msg"] === "first ping answered");
      if (typeof found?.["pid"] === "number") appPid = found["pid"];
      return appPid !== undefined;
    }, { timeout: 45_000 }).toBe(true);
    expect(existsSync(join(profile, "cairn.db"))).toBe(true);
    expect(upfork.log).toEqual([]);
    spawnSync("taskkill", ["/PID", String(appPid)], { stdio: "ignore" });
    await expect.poll(() => child.exitCode, { timeout: 15_000 }).toBe(0);
  } finally {
    if (child.pid && child.exitCode === null) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    const log = join(profile, "logs", "main.log");
    if (existsSync(log)) copyFileSync(log, join(out, "portable-main.log"));
  }
});
