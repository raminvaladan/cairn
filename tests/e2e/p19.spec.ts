import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { closeApp, findPage, launch, type CairnApp, type Launched } from "./app.js";
import { answerFolderDialog, calls, contract, FAKE_KEY, revealInTranscript, say, script } from "./live.js";
import { catchUpForkBrowser, UpForkFake } from "./upfork-fake.js";

const OUT = "artifacts/p19/screens";
const PROJECT = "Node پروژهٔ نمونه";
const PROMPT = "در فایل `greet.cjs` کلمهٔ Hello را به Welcome تغییر بده و آزمون‌ها را اجرا کن.";
const REPLY = "Node اکنون پیام خوش‌آمدگويي را در `greet.cjs` نشان می‌دهد.";
const LEARNING = "این آزمون ثابت کرد که پیام جدید نام را هم نشان می‌دهد.";
const CODE = 'const word = "كتاب";';
const fake = new FakeProvider({ script: {} });
const upfork = new UpForkFake();
const mediaSessions = new WeakMap<Page, CDPSession>();
let running: Launched | undefined;
let sandbox: string | undefined;

test.beforeAll(async () => {
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7312";
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/api/cairn/v1/config";
  await fake.start(7313);
  await upfork.start(7312);
  mkdirSync(OUT, { recursive: true });
});
test.afterAll(async () => {
  await Promise.all([fake.stop(), upfork.stop()]);
});
test.afterEach(async () => {
  if (running) await closeApp(running.app);
  if (sandbox) rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
  running = undefined;
  sandbox = undefined;
});

async function captureBoth(app: CairnApp, page: Page, name: string): Promise<void> {
  const cdp = mediaSessions.get(page) ?? await page.context().newCDPSession(page);
  mediaSessions.set(page, cdp);
  for (const theme of ["light", "dark"] as const) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, theme);
    await cdp.send("Emulation.setEmulatedMedia", { features: [
      { name: "prefers-color-scheme", value: theme },
      { name: "prefers-reduced-motion", value: "reduce" },
      { name: "prefers-reduced-transparency", value: "no-preference" },
    ] });
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
    await page.screenshot({ path: join(OUT, `${theme}-${name}.png`), animations: "disabled", timeout: 20_000 });
  }
}

test("P19 review journey from fresh setup through Persian task, Changes and passing Proof", async () => {
  test.setTimeout(360_000);
  sandbox = mkdtempSync(join(tmpdir(), "cairn-e2e-p19-"));
  const project = join(sandbox, PROJECT);
  const profile = join(sandbox, "profile");
  mkdirSync(project);
  mkdirSync(profile);
  const file = join(project, "greet.cjs");
  writeFileSync(join(project, "package.json"), JSON.stringify({ private: true, scripts: { test: "node --test" } }));
  writeFileSync(file, 'module.exports = (name) => `Hello, ${name}!`;\n');
  writeFileSync(join(project, "greet.test.cjs"), 'const test = require("node:test");\nconst assert = require("node:assert/strict");\nconst greet = require("./greet.cjs");\ntest("greets by name", () => assert.equal(greet("Ada"), "Welcome, Ada!"));\n');
  execFileSync("git", ["init", "-q"], { cwd: project, windowsHide: true });

  running = await launch(["--cairn-gallery"], profile, { verifyProjectChoice: true });
  const { app, page } = running;
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().startsWith("app://cairn/index.html"))?.setContentSize(1320, 800);
  });
  const welcome = page.getByTestId("first-run");
  await expect(welcome).toBeVisible();
  await captureBoth(app, page, "01-first-run");
  const help = page.getByRole("button", { name: "Cairn help" });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
  await help.click();
  const helpDialog = page.getByRole("dialog", { name: "Cairn help" });
  await expect(helpDialog.getByText("Keyboard shortcuts")).toBeVisible();
  await expect(helpDialog).toHaveCSS("animation-duration", "0.22s");
  await captureBoth(app, page, "02-help");
  await expect(helpDialog).toHaveCSS("animation-duration", "0.001s");
  await page.keyboard.press("Escape");
  await expect(helpDialog).toBeHidden();
  await expect(help).toBeFocused();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Search actions and sessions" }).fill("help");
  await expect(page.getByText("Open Cairn help", { exact: true })).toBeVisible();
  await captureBoth(app, page, "03-command-palette");
  await page.getByText("Open Cairn help", { exact: true }).click();
  await expect(helpDialog).toBeVisible();
  await helpDialog.getByRole("button", { name: "Done" }).click();

  script(fake, []);
  await welcome.getByTestId("first-run-add-key").click();
  await welcome.getByRole("radio", { name: "Another (OpenAI-compatible)" }).click();
  await welcome.getByTestId("setting-add-base").fill(fake.baseUrl);
  await welcome.getByTestId("setting-add-key-input").fill("PLACEHOLDER-p19-rejected");
  await welcome.getByTestId("setting-add-key-save").click();
  await expect(welcome.getByRole("alert")).toBeVisible();
  await captureBoth(app, page, "04-key-error");
  await welcome.getByTestId("setting-add-key-input").fill(FAKE_KEY);
  await welcome.getByTestId("setting-add-key-save").click();
  await expect(welcome.getByTestId("setting-add-key-form")).toBeHidden();
  await welcome.getByRole("button", { name: "Test connection" }).click();
  await expect(welcome.getByRole("status")).toBeVisible();

  await answerFolderDialog(app, project);
  await welcome.getByRole("button", { name: "Open a folder…" }).click();
  const privacy = page.getByTestId("project-lessons");
  await expect(privacy).toBeVisible();
  await captureBoth(app, page, "05-project-lessons");
  await privacy.getByRole("button", { name: "No, this project is private" }).click();
  await expect(page.getByTestId("checks-card")).toContainText("npm run test");
  await captureBoth(app, page, "06-project-checks");
  await page.getByTestId("checks-confirm").click();
  await expect(page.getByTestId("checks-card")).toBeHidden();
  await page.getByTestId("model-picker").click();
  await expect(page.getByTestId("model-option-fake-model")).toBeVisible();
  await captureBoth(app, page, "07-model-picker");
  await page.getByTestId("model-option-fake-model").click();
  await page.getByTestId("mode-picker").click();
  await expect(page.getByTestId("mode-option-manual")).toBeVisible();
  await captureBoth(app, page, "08-mode-picker");
  await page.getByTestId("mode-option-manual").click();

  script(fake, [
    contract("آزمون خوش‌آمدگویی با npm run test بگذرد"),
    calls({ name: "task_list", args: { items: [{ text: "Welcome را در پیام قرار بده", state: "in_progress" }] } }),
    calls({ name: "edit_file", args: { path: "greet.cjs", old: "Hello", new: "Welcome" } }),
    calls({ name: "task_list", args: { items: [{ text: "Welcome را در پیام قرار بده", state: "completed" }] } }),
    say(`${REPLY}\n\n- فایل \`greet.cjs\` به‌روز شد.\n\n| مورد | نتیجه |\n| --- | --- |\n| پیام | Welcome |\n\n\`\`\`js\n${CODE}\n\`\`\``),
    say(LEARNING),
  ]);
  await page.locator("#composer").fill(PROMPT);
  await page.getByTestId("send-button").click();
  const permission = page.getByTestId("permission-question");
  await expect(permission).toContainText("greet.cjs");
  await captureBoth(app, page, "09-permission");
  await permission.getByRole("button", { name: "Allow once" }).click();
  const proof = page.getByTestId("proof-card").last();
  await expect(proof).toHaveAttribute("data-verdict", "done", { timeout: 60_000 });
  expect(readFileSync(file, "utf8")).toContain("Welcome");
  const reply = page.locator("[data-row=assistant]:not([data-learning])").filter({ hasText: "خوش‌آمدگویی" });
  const paragraph = reply.locator("p").filter({ hasText: "خوش‌آمدگویی" });
  await revealInTranscript(page, paragraph);
  await expect(paragraph).toHaveAttribute("dir", "rtl");
  await expect(paragraph.locator('code[dir="ltr"]')).toContainText("greet.cjs");
  const code = reply.getByLabel("js code");
  await expect(code).toContainText(CODE);
  await expect(reply.locator('table[dir="rtl"]')).toContainText("Welcome");
  await code.scrollIntoViewIfNeeded();
  await expect(paragraph).toBeInViewport();
  await captureBoth(app, page, "10-persian-transcript");

  const tab = (name: string) => page.getByRole("tab", { name, exact: true });
  await page.getByRole("button", { name: "Session details", exact: true }).click();
  await tab("Changes").click();
  await expect(page.getByTestId("change-file")).toContainText("Welcome");
  await captureBoth(app, page, "11-changes");
  await page.getByTestId("changes-view").getByText("Git", { exact: true }).click();
  await expect(page.getByTestId("git-tab")).toBeVisible();
  await captureBoth(app, page, "12-git");
  await tab("Proof").click();
  const check = page.getByTestId("proof-panel").getByTestId("proof-check");
  await expect(check).toHaveAttribute("data-result", "passed");
  await expect(check).toContainText("exit 0");
  await captureBoth(app, page, "13-proof");
  for (const name of ["Context", "Tasks", "Output", "Browser"]) {
    await tab(name).click();
    await expect(tab(name)).toHaveAttribute("aria-selected", "true");
    await captureBoth(app, page, `panel-${name.toLowerCase()}`);
  }
  await page.keyboard.press("Control+j");
  await expect(page.getByTestId("panel")).toBeHidden();

  const search = page.getByTestId("session-search");
  await search.fill("نمونه‌ای که وجود ندارد");
  await expect(page.getByText(/No session matches/)).toBeVisible();
  await captureBoth(app, page, "14-session-search-empty");
  await page.getByRole("button", { name: "Clear search", exact: true }).click();
  await expect(search).toHaveValue("");
  for (const [button, screen, name] of [
    ["home-button", "home-page", "project-home"],
    ["decisions-button", "decisions-page", "waiting-for-you"],
    ["board-button", "board-page", "overnight-board"],
    ["skills-button", "skills-page", "skills"],
    ["memory-button", "memory-page", "memory"],
    ["knowing-button", "know-page", "project-knowledge"],
    ["mcp-button", "mcp-page", "mcp"],
    ["environments-button", "environments-page", "environments"],
  ] as const) {
    await page.getByTestId(button).first().click();
    await expect(page.getByTestId(screen)).toBeVisible();
    await captureBoth(app, page, `page-${name}`);
    if (screen === "mcp-page") {
      await page.getByTestId("lesson-search-open").click();
      await expect(page.getByTestId("lesson-search-dialog")).toBeVisible();
      await captureBoth(app, page, "page-lesson-search");
      await page.keyboard.press("Escape");
      await catchUpForkBrowser(app);
      await page.getByRole("button", { name: "Sign in to UpFork" }).click();
      const browserUrl = () => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.at(-1) ?? "");
      await expect.poll(browserUrl).toContain("/oauth/authorize?");
      expect((await fetch(upfork.consent(await browserUrl()))).status).toBe(200);
      const sharing = page.getByTestId("sharing-question");
      await expect(sharing).toBeVisible();
      await captureBoth(app, page, "page-sharing-choice");
      await sharing.getByRole("radio", { name: /Don't share/ }).click();
      await sharing.getByRole("button", { name: "Save my choice" }).click();
      await page.getByTestId("sent-lessons-open").click();
      await expect(page.getByTestId("sent-lessons-page")).toBeVisible();
      await captureBoth(app, page, "page-sent-lessons");
      await page.getByTestId("sent-lessons-back").click();
    }
  }
  await page.getByTestId("environment-search").fill("نمونه");
  await page.getByTestId("environment-row").getByText(PROJECT, { exact: true }).click();
  await expect(page.getByTestId("environment-name-input")).toHaveValue(PROJECT);
  await captureBoth(app, page, "page-environment-editor");
  await page.getByTestId("environment-name-input").fill("Node پروژهٔ كيفيت");
  await page.getByTestId("environment-save").click();
  await expect(page.getByText("Environment saved.", { exact: true })).toBeVisible();
  await page.getByTestId("environments-button").click();
  await page.getByTestId("environment-search").fill("کیفیت");
  const environment = page.getByTestId("environment-row").getByText("Node پروژهٔ کیفیت", { exact: true });
  await expect(environment).toHaveAttribute("dir", "rtl");
  await environment.click();
  await expect(page.getByTestId("environment-name-input")).toHaveValue("Node پروژهٔ كيفيت");
  await expect(page.getByText("Environment saved.", { exact: true })).toBeHidden();

  await page.keyboard.press("Control+,");
  const settings = page.getByTestId("settings-dialog");
  await expect(settings).toBeVisible();
  const nav = settings.getByTestId("settings-nav");
  await nav.getByRole("button", { name: "Appearance", exact: true }).click();
  for (const theme of ["Light", "Dark", "System"]) {
    const option = settings.getByTestId("theme-choice").getByRole("radio", { name: theme, exact: true });
    await option.click();
    await expect(option).toBeChecked();
    await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe(theme.toLowerCase());
  }
  const sections = nav.getByRole("button");
  for (const button of await sections.all()) {
    const section = await button.getAttribute("data-section-link");
    await button.click();
    await expect(button).toHaveAttribute("aria-current", "true");
    await expect(settings.locator("[data-section]")).toHaveCount(1);
    await expect(settings.locator(`[data-section="${section}"]`)).toBeVisible();
    await expect(settings.locator(`[data-section="${section}"] h3`).first()).toBeInViewport();
    await captureBoth(app, page, `settings-${section}`);
  }
  const content = settings.getByTestId("settings-content");
  await content.evaluate((el) => { el.scrollTop = 500; });
  const firstSection = await sections.first().getAttribute("data-section-link");
  await sections.first().click();
  await expect(content.locator("[data-section]")).toHaveCount(1);
  await expect(content.locator(`[data-section="${firstSection}"]`)).toBeVisible();
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(0);
  await page.keyboard.press("Escape");
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().startsWith("app://cairn/index.html"))?.setContentSize(800, 560);
  });
  await expect(page.getByTestId("sidebar")).toBeHidden();
  await help.click();
  await expect(helpDialog.getByRole("button", { name: "Done" })).toBeInViewport();
  expect(await helpDialog.evaluate((el) => el.scrollWidth)).toBe(await helpDialog.evaluate((el) => el.clientWidth));
  await captureBoth(app, page, "minimum-window-help");
  await page.keyboard.press("Escape");
  const gallery = await findPage(app, "gallery.html");
  await gallery.locator("#persian").evaluate((section) => section.scrollIntoView({ block: "start", behavior: "instant" }));
  await captureBoth(app, gallery, "gallery-persian");
});
