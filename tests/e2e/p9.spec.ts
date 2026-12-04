/**
 * P9 — UpFork inside Cairn, in the installed app. UpFork is the fake (tests/e2e/upfork-fake.ts, 7312, with UpFork's real
 * tool names); a server the person adds is built with the official MCP server SDK (7311); every model reply comes from
 * the scripted fake provider (7313). The test captures the system browser handoff so it
 * reads the address Cairn opened, plays UpFork's consent page, and loads Cairn's loopback address as the browser would.
 *
 *  1. The MCP page, light and dark: sign-in through the browser on a slow link, UpFork's locked rows, a group setting,
 *     the master switch; a server the person adds, its tools with inputs and the whole schema, a tool blocked.
 *  2. A session: the lesson the scripted error has (its trust word, the rule), "Helped" sent only on the person's word,
 *     the products offered before a component, the bare-lesson draft read, edited and sent; the blocked tool refused.
 *  3. A link dropped mid-sign-in says so plainly and the next try works; then UpFork blocked after sign-in: the app
 *     opens again, keeps the sign-in, and a session completes with the person's own key.
 *  4. The master switch off: the "knowledge off" mark, and nothing reached UpFork during the session.
 * Screenshots of each in both themes under artifacts/p9/.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount, answerFolderDialog, calls, revealInTranscript, say, script } from "./live.js";
import { FAKE_ERROR, FAKE_LESSON, catchUpForkBrowser, UpForkFake } from "./upfork-fake.js";
import { McpFake } from "./mcp-fake.js";

const OUT = "artifacts/p9";
const fake = new FakeProvider({ script: {} });
const upfork = new UpForkFake();
const notes = new McpFake();
let current: Launched | undefined;
const temp: string[] = [];

test.beforeAll(async () => {
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7312";
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/api/cairn/v1/config";
  await fake.start(7313);
  await upfork.start(7312);
  await notes.start(7311);
});
test.afterAll(async () => {
  await fake.stop();
  await upfork.stop();
  await notes.stop();
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7310";
});
test.beforeEach(() => {
  upfork.log.length = 0;
  upfork.blocked = false;
  upfork.delayMs = 0;
  upfork.avatarData = undefined;
  upfork.dropNextToken = false;
  upfork.quotaUsed = 0;
  upfork.drafts.length = 0;
  upfork.intake.length = 0;
  upfork.sharing = { enabled: false, changedAt: null };
  upfork.ratings.length = 0;
  notes.called.length = 0;
});
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  for (const d of temp.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

async function setTheme(app: CairnApp, page: Page, theme: "light" | "dark"): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
}

/** The window in both themes, captured by Electron with transitions off (LESSONS P11.2–3, P14.4). */
async function shoot(app: CairnApp, page: Page, name: string, at?: Locator): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.evaluate(() => {
    const s = document.createElement("style");
    s.id = "p9-no-transitions";
    s.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}";
    document.head.append(s);
  });
  if (at) await at.scrollIntoViewIfNeeded();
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
  await page.evaluate(() => document.getElementById("p9-no-transitions")?.remove());
}

async function lastOpened(app: CairnApp, previous?: string): Promise<string> {
  let url: string | undefined;
  await expect
    .poll(async () => {
      url = await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.at(-1));
      return url === previous ? "" : (url ?? "");
    }, { timeout: 20_000 })
    .toMatch(/\/oauth\/authorize\?/);
  return url!;
}

/** Signs in from the MCP page: Cairn opens the browser; the test plays it (consent, then Cairn's loopback address). */
async function signIn(app: CairnApp, page: Page, o: { shotWhileWaiting?: boolean } = {}): Promise<void> {
  await page.getByTestId("upfork-signin").first().click();
  await expect(page.getByTestId("upfork-signin-dialog")).toBeVisible();
  const authorize = await lastOpened(app);
  if (o.shotWhileWaiting) await shoot(app, page, "signin-waiting");
  const back = upfork.consent(authorize);
  const r = await fetch(back);
  expect(r.status).toBe(200);
  await expect(page.getByTestId("upfork-signin-dialog")).toBeHidden({ timeout: 30_000 });
  await expect(page.getByTestId("upfork-account")).toHaveAttribute("data-state", "signed_in");
  await answerSharing(page);
}

/** P9b: the sharing question comes once after the first sign-in; P9's specs answer "Don't share" (the plan's quota). */
async function answerSharing(page: Page): Promise<void> {
  const q = page.getByTestId("sharing-question");
  await expect(q).toBeVisible({ timeout: 20_000 });
  await q.getByTestId("sharing-choice-off").click();
  await q.getByTestId("sharing-save").click();
  await expect(q).toBeHidden({ timeout: 20_000 });
}

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-p9-"));
  temp.push(dir);
  writeFileSync(join(dir, "README.md"), "# A small project\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "small", private: true, dependencies: { react: "^19.3.1" } }, null, 2));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "values.ts"), "export const a = 1;\n");
  return dir;
}

/** Scrolls the MCP page to its top (the title row and the first group in view). */
async function mcpTop(page: Page): Promise<void> {
  await page.getByTestId("mcp-page").evaluate((e) => e.scrollTo({ top: 0 }));
}

async function openMcp(page: Page): Promise<void> {
  await page.getByTestId("mcp-button").click();
  await expect(page.getByTestId("mcp-page")).toBeVisible();
  await expect(page.getByTestId("mcp-server").first()).toBeVisible({ timeout: 30_000 });
}

async function newSession(app: CairnApp, page: Page, folder: string, text: string): Promise<void> {
  await answerFolderDialog(app, folder);
  await page.keyboard.press("Control+N");
  await page.getByTestId("empty-action").click();
  await expect(page.locator("#composer")).not.toHaveAttribute("placeholder", /Open a folder first/, { timeout: 15_000 });
  await page.getByTestId("model-picker").click();
  await page.getByTestId("model-option-fake-model").click();
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-bypass").click();
  await page.getByTestId("bypass-dialog").getByRole("button", { name: "Switch to Bypass" }).click();
  await page.locator("#composer").fill(text);
  await expect(page.getByTestId("send-button")).toBeEnabled({ timeout: 10_000 });
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 20_000 });
}

test("the MCP page: sign-in on a slow link, UpFork's locks, the master switch, a server the person adds (light and dark)", async () => {
  current = await launch();
  const { app, page } = current;
  await catchUpForkBrowser(app);
  const account = page.getByTestId("sidebar-account");
  await expect(account).toHaveAccessibleName("UpFork account (signed out)");
  upfork.avatarData = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=";
  await openMcp(page);
  // Signed out: UpFork shows what a guest sees, and says sign-in is needed.
  await expect(page.getByTestId("upfork-account")).toHaveAttribute("data-state", "signed_out");
  await expect(page.locator('[data-testid="mcp-server"][data-server="upfork"]')).toHaveAttribute("data-state", "signed_out");
  upfork.delayMs = 2_500; // a slow link: every answer from UpFork takes 2.5 s
  await signIn(app, page, { shotWhileWaiting: true });
  upfork.delayMs = 0;
  await expect(page.getByTestId("upfork-account")).toContainText("Signed in as Test Member");
  await expect(account).toHaveAccessibleName("Account settings");
  await expect.poll(() => account.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  await account.click();
  const accountMenu = page.getByRole("menu", { name: "Account settings" });
  await expect(accountMenu.getByRole("menuitem", { name: "Account settings" })).toBeVisible();
  await expect(accountMenu.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
  await expect(accountMenu).toHaveAttribute("data-placement", "above");
  await page.keyboard.press("Escape");
  await expect(account).toHaveAccessibleName("Account settings");
  await account.click();
  await accountMenu.getByRole("menuitem", { name: "Account settings" }).click();
  await expect(page.getByTestId("settings-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("knowledge-quota")).toContainText("of 50 lesson lookups left");
  // The tools a signed-in member has: listed again for the account.
  await page.getByTestId("mcp-server").getByRole("button", { name: "UpFork actions" }).click();
  await page.getByRole("menuitem", { name: "List its tools again" }).click();
  const row = (name: string) => page.locator(`[data-testid="mcp-tool"][data-tool="${name}"]`);
  await expect(row("confirm_lesson")).toBeVisible({ timeout: 20_000 });
  await expect(row("preflight")).toHaveAttribute("data-locked", "fixed");
  await expect(row("preflight").getByTestId("mcp-lock")).toContainText("Cairn itself calls this");
  await expect(row("confirm_lesson")).toHaveAttribute("data-level", "ask");
  await expect(row("confirm_lesson").locator('[data-level="allow"]')).toBeDisabled();
  await expect(row("confirm_lesson").getByTestId("mcp-lock")).toContainText("never run without asking");
  await expect(row("buy_link").getByTestId("mcp-inputs")).toHaveText("Takes 3 inputs: product, plan, cycle");
  await expect(row("sign_in")).toHaveCount(0);
  // One menu for a whole group: "Always allow for all" leaves the locked rows asking.
  await page.locator('[data-testid="mcp-group"][data-group="write"]').getByTestId("mcp-group-menu").click();
  await page.getByRole("menuitem", { name: "Always allow for all" }).click();
  await expect(row("dispute_lesson")).toHaveAttribute("data-level", "ask");
  await row("dispute_lesson").locator('[data-level="block"]').click();
  await expect(row("dispute_lesson")).toHaveAttribute("data-level", "block");
  await row("dispute_lesson").locator('[data-level="ask"]').click();
  await expect(row("dispute_lesson")).toHaveAttribute("data-level", "ask");
  // P9b: UpFork's lesson-writing tool is never shown (a lesson leaves only from the draft dialog's buttons).
  await expect(row("draft_lesson")).toHaveCount(0);
  await mcpTop(page);
  await shoot(app, page, "mcp-upfork");
  await page.locator('[data-testid="mcp-group"][data-group="write"]').scrollIntoViewIfNeeded();
  await shoot(app, page, "mcp-upfork-locks");

  // A server the person adds: its tools with their inputs, and the whole schema.
  await page.getByTestId("mcp-add").click();
  await page.getByTestId("mcp-name-input").fill("Notes");
  await page.getByTestId("mcp-url-input").fill(notes.url);
  await page.getByTestId("mcp-add-confirm").click();
  const server = page.locator('[data-testid="mcp-server"][data-server="notes"]');
  await expect(server).toHaveAttribute("data-state", "connected", { timeout: 20_000 });
  const add = server.locator('[data-testid="mcp-tool"][data-tool="add_note"]');
  await expect(add).toHaveAttribute("data-level", "ask");
  await expect(add.getByTestId("mcp-inputs")).toHaveText("Takes 3 inputs: text, tag, colour");
  await add.getByTestId("mcp-schema-toggle").click();
  await expect(add.getByTestId("mcp-schema")).toContainText('"yellow"');
  await server.locator('[data-testid="mcp-tool"][data-tool="read_note"]').locator('[data-level="block"]').click();
  await expect(server.locator('[data-testid="mcp-tool"][data-tool="read_note"]')).toHaveAttribute("data-level", "block");
  await mcpTop(page);
  await shoot(app, page, "mcp-notes", add);

  // The master switch: off, and the words say what it means.
  await page.getByTestId("knowledge-switch").click();
  await expect(page.getByTestId("knowledge-switch")).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("knowledge-words")).toContainText("Cairn calls UpFork for nothing on its own");
  await mcpTop(page);
  await shoot(app, page, "knowledge-off");
  await page.getByTestId("knowledge-switch").click();
  await expect(page.getByTestId("knowledge-switch")).toHaveAttribute("aria-checked", "true");
});

test("a session: the error's lesson with its trust word, Helped sent on the person's word, products before a component, the draft sent, the blocked tool refused", async () => {
  current = await launch();
  const { app, page } = current;
  await catchUpForkBrowser(app);
  await addFakeAccount(page, fake);
  await openMcp(page);
  await signIn(app, page);
  await expect(page.getByTestId("sidebar-account")).toContainText("TM");
  await expect(page.getByTestId("sidebar-account").locator("img")).toHaveCount(0);
  const folder = project();
  const flaky = join(folder, "check.js");
  writeFileSync(flaky, "const fs=require('fs');if(!fs.existsSync(__dirname+'/fixed.txt')){console.error('Error: ZQ-1234 the gizmo is not primed');process.exit(1)}console.log('gizmo ok')\n");
  script(fake, [
    calls({ name: "run_command", args: { command: `node -e "console.error('${FAKE_ERROR}'); process.exit(1)"` } }),
    calls({ name: "run_command", args: { command: `node "${flaky}"` } }),
    calls({ name: "write_file", args: { path: "fixed.txt", content: "primed\n" } }),
    calls({ name: "run_command", args: { command: `node "${flaky}"` } }),
    say("The widget registry needed its cache warmed (the UpFork lesson), and the gizmo check passes now."),
  ]);
  await newSession(app, page, folder, "Build a testimonials component and make the gizmo check pass.");
  const lesson = page.locator(`[data-testid="lesson-row"][data-lesson="${FAKE_LESSON.number}"]`);
  const draft = page.getByTestId("draft-row");
  // S1: the session first runs to its end (the view pinned to the newest row), then each earlier row is brought into
  // view before it is judged. Waiting for the lesson row while the session was still running was wrong: the
  // transcript keeps only the rows near the view in the page, so a row that came early could leave it before the
  // poll saw it (the supervisor's whole run on 8b870fd: "not found" for 60 s; 5 / 5 alone).
  await expect(page.getByText("the gizmo check passes now").first()).toBeVisible({ timeout: 60_000 });
  const atEnd = await page.getByTestId("transcript").evaluate((el, number) => {
    const row = el.querySelector(`[data-testid="lesson-row"][data-lesson="${number}"]`)?.closest<HTMLElement>("[role=article]");
    // The list keeps rows within 600 px above the view: how far inside that edge the lesson row's bottom is.
    const marginPx = row ? Math.round(row.offsetTop + row.offsetHeight - (el.scrollTop - 600)) : null;
    return { rowsInPage: el.querySelectorAll("[role=article]").length, rows: Number(el.querySelector("[role=article]")?.getAttribute("aria-setsize") ?? 0), scrollTop: Math.round(el.scrollTop), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, lessonInsideTheEdgePx: marginPx };
  }, FAKE_LESSON.number);
  console.log(`[p9] when the session ended: lesson row in the page ${await lesson.count()}, ${JSON.stringify(atEnd)}`);
  await revealInTranscript(page, lesson);
  await expect(lesson).toBeVisible();
  await expect(lesson).toHaveAttribute("data-trust", "unverified");
  await expect(lesson).toHaveAttribute("data-trigger", "error");
  await expect(lesson.getByTestId("lesson-rule")).toHaveText(FAKE_LESSON.rule);
  await revealInTranscript(page, page.getByTestId("products-row"));
  await expect(page.getByTestId("products-row")).toContainText("Fake testimonials wall");
  await revealInTranscript(page, draft);
  await expect(draft).toBeVisible();
  await revealInTranscript(page, lesson);
  // Nothing sent so far but the named calls.
  expect(new Set(upfork.calls().map((c) => c.tool))).toEqual(new Set(["preflight", "search_lessons", "search_products"]));
  expect(upfork.ratings).toEqual([]);
  expect(upfork.intake).toEqual([]);
  await shoot(app, page, "session-lesson", lesson);
  // Helped: noted, then sent only because the person pressed "Send to UpFork".
  await lesson.getByTestId("lesson-helped").click();
  await expect(page.getByTestId("lesson-rate-dialog")).toBeVisible();
  await shoot(app, page, "lesson-helped-dialog");
  await page.getByTestId("lesson-rate-send").click();
  await expect(lesson.getByTestId("lesson-rated")).toHaveText("You said it helped · sent to UpFork");
  await expect.poll(() => upfork.ratings.map((r) => r.tool)).toEqual(["confirm_lesson"]);
  // The draft: read, edited, sent.
  await revealInTranscript(page, draft);
  await draft.getByTestId("draft-open").click();
  await expect(page.getByTestId("draft-dialog")).toBeVisible();
  await expect(page.getByTestId("draft-field-happened")).toHaveValue("Error: ZQ-1234 the gizmo is not primed");
  await page.getByTestId("draft-field-title").fill("The gizmo check needs fixed.txt before it passes");
  // The "Sent to UpFork" toast of the rating goes first, so the shot shows the dialog's own buttons.
  await expect(page.getByText(`Sent to UpFork: ${FAKE_LESSON.number} helped here.`)).toBeHidden({ timeout: 20_000 });
  await shoot(app, page, "draft-dialog");
  await page.getByTestId("draft-only").click();
  await expect(draft).toHaveAttribute("data-outcome", "sent", { timeout: 20_000 });
  expect(upfork.intake.map((d) => [d.title, d.publish])).toEqual([["The gizmo check needs fixed.txt before it passes", false]]);
  await shoot(app, page, "session-draft-sent", draft);
});

test("a dropped link mid-sign-in says so and the next try works; UpFork blocked afterwards: the app opens, keeps the sign-in and works with the person's own key", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-p9-data-"));
  temp.push(dataDir);
  current = await launch([], dataDir);
  let { app, page } = current;
  await catchUpForkBrowser(app);
  await addFakeAccount(page, fake);
  await openMcp(page);
  upfork.dropNextToken = true;
  await page.getByTestId("upfork-signin").first().click();
  const authorize = await lastOpened(app);
  const back = upfork.consent(authorize);
  expect((await fetch(back)).status).toBe(400);
  await expect(page.getByTestId("upfork-signin-dialog")).toContainText("link dropped after the code was sent", { timeout: 20_000 });
  await shoot(app, page, "signin-dropped");
  await page.getByTestId("upfork-signin-retry").click();
  const back2 = upfork.consent(await lastOpened(app, authorize));
  expect((await fetch(back2)).status).toBe(200);
  await expect(page.getByTestId("upfork-account")).toHaveAttribute("data-state", "signed_in", { timeout: 30_000 });
  await answerSharing(page);
  await closeApp(app);
  current = undefined;

  // UpFork blocked (every connection to it closed) after sign-in: the app opens and works.
  upfork.blocked = true;
  current = await launch([], dataDir);
  ({ app, page } = current);
  await openMcp(page);
  await expect(page.getByTestId("upfork-account")).toHaveAttribute("data-state", "signed_in");
  script(fake, [say("Done with your own key, without UpFork.")]);
  // A concrete task attempts preflight, so the blocked fake must produce the unreachable notice.
  await newSession(app, page, project(), "Debug the TypeScript export in src/values.ts.");
  await expect(page.locator('[data-testid="knowledge-state"][data-state="unreachable"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Done with your own key, without UpFork.")).toBeVisible({ timeout: 60_000 });
  await shoot(app, page, "blocked-works");
});

test("the master switch off: the 'knowledge off' mark, and nothing reached UpFork during the session", async () => {
  current = await launch();
  const { app, page } = current;
  await catchUpForkBrowser(app);
  await addFakeAccount(page, fake);
  await openMcp(page);
  await signIn(app, page);
  await page.getByTestId("knowledge-switch").click();
  await expect(page.getByTestId("knowledge-switch")).toHaveAttribute("aria-checked", "false");
  await page.waitForTimeout(500);
  upfork.log.length = 0;
  script(fake, [calls({ name: "run_command", args: { command: `node -e "console.error('${FAKE_ERROR}'); process.exit(1)"` } }), say("Carried on without UpFork.")]);
  await newSession(app, page, project(), "Build a pricing table component.");
  await expect(page.getByTestId("knowledge-off-mark")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Carried on without UpFork.")).toBeVisible({ timeout: 60_000 });
  expect(upfork.log.filter((r) => r.path !== "/api/cairn/v1/config")).toEqual([]);
  await shoot(app, page, "session-knowledge-off");
});
