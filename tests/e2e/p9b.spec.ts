/**
 * P9b — Cairn uses UpFork's lesson intake (the Cairn side of U1c), in the installed app. UpFork is the fake
 * (tests/e2e/upfork-fake.ts, 7312, answering as U1c's code does); every model reply comes from the scripted fake
 * provider (7313). The system browser is the test, as in P9's spec.
 *
 *  1. The draft dialog's two buttons: what was scrubbed is listed; nothing is sent before a click; "Draft only" sends
 *     publish:false and waits, "Send and publish" sends publish:true and the card shows the number and "Unverified".
 *  2. The sharing question after the first sign-in (share chosen to start with), the switch with its deal, and
 *     "Unlimited while you share" where the quota is shown; off restores the plan's quota.
 *  3. The Sent lessons page from the knowledge card: each lesson with its state; "Take off the site" and "Drop", each
 *     asked first with its consequence.
 *  4. "No lessons from this project": the switch on the page; a solved error there drafts nothing and the session says so.
 * Screenshots of each in both themes under artifacts/p9b/.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount, answerFolderDialog, calls, say, script } from "./live.js";
import { catchUpForkBrowser, UpForkFake } from "./upfork-fake.js";

const OUT = "artifacts/p9b";
const fake = new FakeProvider({ script: {} });
const upfork = new UpForkFake();
let current: Launched | undefined;
const temp: string[] = [];

test.beforeAll(async () => {
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7312";
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/api/cairn/v1/config";
  await fake.start(7313);
  await upfork.start(7312);
});
test.afterAll(async () => {
  await fake.stop();
  await upfork.stop();
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7310";
});
test.beforeEach(() => {
  upfork.log.length = 0;
  upfork.intake.length = 0;
  upfork.sharing = { enabled: false, changedAt: null };
  upfork.quotaUsed = 0;
  upfork.quotaLimit = 50;
  upfork.intakePublish = true;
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
    s.id = "p9b-no-transitions";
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
  await page.evaluate(() => document.getElementById("p9b-no-transitions")?.remove());
}

async function lastOpened(app: CairnApp): Promise<string> {
  let url: string | undefined;
  await expect
    .poll(async () => {
      url = await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.at(-1));
      return url ?? "";
    }, { timeout: 20_000 })
    .toMatch(/\/oauth\/authorize\?/);
  return url!;
}

/** Signs in from the MCP page (the test plays the browser). The sharing question then comes once; `share` answers it. */
async function signIn(app: CairnApp, page: Page, share: "on" | "off" | "leave" = "off"): Promise<void> {
  await page.getByTestId("upfork-signin").first().click();
  await expect(page.getByTestId("upfork-signin-dialog")).toBeVisible();
  const authorize = await lastOpened(app);
  expect(new URL(authorize).searchParams.get("scope")).toBe("read install lessons");
  const r = await fetch(upfork.consent(authorize));
  expect(r.status).toBe(200);
  await expect(page.getByTestId("upfork-signin-dialog")).toBeHidden({ timeout: 30_000 });
  await expect(page.getByTestId("upfork-account")).toHaveAttribute("data-state", "signed_in");
  if (share === "leave") return;
  const q = page.getByTestId("sharing-question");
  await expect(q).toBeVisible({ timeout: 20_000 });
  await q.getByTestId(`sharing-choice-${share}`).click();
  await q.getByTestId("sharing-save").click();
  await expect(q).toBeHidden({ timeout: 20_000 });
}

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-p9b-"));
  temp.push(dir);
  writeFileSync(join(dir, "README.md"), "# A small project\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "small", private: true, dependencies: { react: "^19.3.1" } }, null, 2));
  return dir;
}

async function openMcp(page: Page): Promise<void> {
  await page.getByTestId("mcp-button").click();
  await expect(page.getByTestId("mcp-page")).toBeVisible();
  await expect(page.getByTestId("knowledge-card")).toBeVisible({ timeout: 30_000 });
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
  // A second session in the app keeps Bypass, and then no confirmation is asked again.
  const confirm = page.getByTestId("bypass-dialog").getByRole("button", { name: "Switch to Bypass" });
  if (await confirm.waitFor({ state: "visible", timeout: 3_000 }).then(() => true, () => false)) await confirm.click();
  await page.locator("#composer").fill(text);
  await expect(page.getByTestId("send-button")).toBeEnabled({ timeout: 10_000 });
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 20_000 });
}

/** A check that fails with `code` until `flag` exists, and the turns that fail it, fix it and pass it. */
function flaky(folder: string, name: string, code: string, flag: string) {
  const file = join(folder, `${name}.js`);
  writeFileSync(file, `const fs=require('fs');if(!fs.existsSync(__dirname+'/${flag}')){console.error('Error: ${code} the ${name} is not ready');process.exit(1)}console.log('${name} ok')\n`);
  const run = calls({ name: "run_command", args: { command: `node "${file}"` } });
  return { run, fix: calls({ name: "write_file", args: { path: flag, content: "ready\n" } }) };
}

test("the draft dialog's two buttons: nothing sent before a click; “Draft only” waits, “Send and publish” is published unverified (light and dark)", async () => {
  current = await launch();
  const { app, page } = current;
  await catchUpForkBrowser(app);
  await addFakeAccount(page, fake);
  await openMcp(page);
  await signIn(app, page, "on");
  const folder = project();
  const a = flaky(folder, "gauge", "GA-2201", "gauge.flag");
  const b = flaky(folder, "meter", "ME-3302", "meter.flag");
  script(fake, [a.run, b.run, a.fix, a.run, b.fix, b.run, say("Both checks pass now.")]);
  await newSession(app, page, folder, "Make the gauge and meter checks pass.");
  const drafts = page.getByTestId("draft-row");
  await expect(drafts).toHaveCount(2, { timeout: 60_000 });
  await expect(page.getByText("Both checks pass now.").first()).toBeVisible({ timeout: 60_000 });
  // Sharing on, in Bypass: still nothing has gone to the intake.
  expect(upfork.lessonPosts()).toEqual([]);
  expect(upfork.calls("draft_lesson")).toEqual([]);

  // The first: read (the scrubbed project path listed), then "Draft only".
  await drafts.nth(0).getByTestId("draft-open").click();
  // The previous dialog can still be playing its exit, and Playwright's role locator can match the inert portal.
  const dialog = page.getByRole("dialog", { name: "Send this lesson to UpFork?", exact: true }).and(page.locator('[data-state="open"]'));
  const title = dialog.getByRole("textbox", { name: "The surprise, in a line", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("draft-replaced")).toContainText("<project>");
  await expect(dialog.getByTestId("draft-dialog-note")).toContainText("labelled “unverified”");
  await expect(dialog.getByTestId("draft-only")).toBeVisible();
  await expect(dialog.getByTestId("draft-publish")).toBeVisible();
  await expect(dialog.getByTestId("draft-field-happened")).toHaveValue(/GA-2201/);
  await expect(title).toHaveAttribute("id", /\S/);
  const firstTitleId = await title.getAttribute("id");
  await title.fill("The gauge check needs gauge.flag before it passes");
  await dialog.getByTestId("draft-field-topic").fill("testing");
  await page.waitForTimeout(300);
  await shoot(app, page, "draft-dialog-buttons");
  await dialog.getByTestId("draft-replaced").scrollIntoViewIfNeeded();
  expect(upfork.lessonPosts()).toEqual([]);
  await dialog.getByTestId("draft-only").click();
  await expect(drafts.nth(0)).toHaveAttribute("data-outcome", "sent", { timeout: 30_000 });
  await expect(drafts.nth(0)).toHaveAttribute("data-state", "waiting");
  expect(upfork.lessonPosts().map((p) => p.json?.["publish"])).toEqual([false]);

  // The second: "Send and publish".
  await drafts.nth(1).getByTestId("draft-open").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("draft-field-happened")).toHaveValue(/ME-3302/);
  await expect(title).toHaveAttribute("id", /\S/);
  expect(await title.getAttribute("id")).not.toBe(firstTitleId);
  await title.fill("The meter check needs meter.flag before it passes");
  await dialog.getByTestId("draft-field-topic").fill("testing");
  await dialog.getByTestId("draft-publish").click();
  await expect(drafts.nth(1)).toHaveAttribute("data-state", "published", { timeout: 30_000 });
  await expect(drafts.nth(1).getByTestId("draft-outcome")).toContainText("Unverified");
  expect(upfork.lessonPosts().map((p) => p.json?.["publish"])).toEqual([false, true]);
  const keys = upfork.lessonPosts().map((p) => p.json?.["key"]);
  expect(new Set(keys).size).toBe(2);
  await shoot(app, page, "draft-sent-both", drafts.nth(1));

  // UpFork permits account-side edits and Cairn's list returns titles only, so publishing opens the account page.
  await openMcp(page);
  await page.getByTestId("sent-lessons-open").click();
  const sent = page.getByTestId("sent-lesson");
  await expect(sent).toHaveCount(2, { timeout: 20_000 });
  const waiting = sent.filter({ has: page.getByText("The gauge check needs gauge.flag before it passes") });
  await waiting.getByTestId("sent-lesson-review-publish").click();
  const opened = await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.at(-1) ?? "");
  expect(opened).toBe("http://127.0.0.1:7312/account/lessons");
  expect(upfork.log.filter((r) => r.path.endsWith("/publish"))).toEqual([]);
});

test("the sharing question after the first sign-in; the switch with its deal; “Unlimited while you share”; off restores the quota (light and dark)", async () => {
  current = await launch();
  const { app, page } = current;
  await catchUpForkBrowser(app);
  await openMcp(page);
  await signIn(app, page, "leave");
  const q = page.getByTestId("sharing-question");
  await expect(q).toBeVisible({ timeout: 20_000 });
  await expect(q.getByTestId("sharing-choice-on")).toHaveAttribute("aria-checked", "true");
  await shoot(app, page, "sharing-question");
  expect(upfork.log.filter((r) => r.path === "/api/cairn/v1/sharing")).toEqual([]);
  await q.getByTestId("sharing-save").click();
  await expect(q).toBeHidden({ timeout: 20_000 });
  await expect(page.getByTestId("sharing-row")).toHaveAttribute("data-sharing", "on");
  await expect(page.getByTestId("knowledge-quota")).toContainText("Unlimited while you share");
  expect(upfork.log.filter((r) => r.path === "/api/cairn/v1/sharing").map((r) => r.json)).toEqual([{ enabled: true, appVersion: expect.any(String) }]);
  await page.getByTestId("mcp-page").evaluate((e) => e.scrollTo({ top: 0 }));
  await shoot(app, page, "sharing-on");
  await page.getByTestId("sharing-switch").click();
  await expect(page.getByTestId("sharing-row")).toHaveAttribute("data-sharing", "off");
  await expect(page.getByTestId("knowledge-quota")).toContainText("of 50 lesson lookups left");
  await shoot(app, page, "sharing-off");
  // Asked once: after a reload of the page it does not come back.
  await page.getByTestId("mcp-button").click();
  await page.waitForTimeout(800);
  await expect(q).toBeHidden();
  expect(upfork.lessonPosts()).toEqual([]);
});

test("the Sent lessons page: states, “Take off the site” and “Drop”, each asked first (light and dark)", async () => {
  current = await launch();
  const { app, page } = current;
  await catchUpForkBrowser(app);
  await openMcp(page);
  await signIn(app, page, "off");
  // Two lessons already sent from Cairn (as the intake left them): one waiting, one published.
  const base = { topic: "testing", takenOffAt: null, rule: "If you see X, do Y.", publish: false, body: { appVersion: "0.1.0", model: "fake-model" } };
  upfork.intake.push(
    { ...base, id: "00000001-0000-4000-8000-000000000001", key: "seed-key-0001", state: "waiting", number: null, title: "The gauge check needs gauge.flag before it passes" },
    { ...base, id: "00000002-0000-4000-8000-000000000002", key: "seed-key-0002", state: "published", number: "L-P9XX", title: "The meter check needs meter.flag before it passes", publish: true },
  );
  await page.getByTestId("sent-lessons-open").click();
  const pageEl = page.getByTestId("sent-lessons-page");
  await expect(pageEl).toBeVisible();
  const rows = page.getByTestId("sent-lesson");
  await expect(rows).toHaveCount(2, { timeout: 20_000 });
  await expect(rows.nth(0)).toHaveAttribute("data-state", "published");
  await expect(rows.nth(0)).toContainText("Published · unverified");
  await expect(rows.nth(1)).toContainText("Draft on your account");
  await shoot(app, page, "sent-lessons");
  await rows.nth(0).getByTestId("sent-lesson-takeoff").click();
  const confirm = page.getByTestId("sent-lesson-confirm");
  await expect(confirm).toContainText("not found");
  await shoot(app, page, "sent-lesson-takeoff-confirm");
  expect(upfork.log.filter((r) => r.method === "DELETE")).toEqual([]);
  await confirm.getByTestId("sent-lesson-confirm-button").click();
  await expect(rows.nth(0)).toHaveAttribute("data-state", "taken_off", { timeout: 20_000 });
  await rows.nth(1).getByTestId("sent-lesson-drop").click();
  await expect(confirm).toContainText("removed from your UpFork account");
  await confirm.getByTestId("sent-lesson-confirm-button").click();
  await expect(rows.nth(1)).toHaveAttribute("data-state", "dropped", { timeout: 20_000 });
  expect(upfork.log.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual(["/api/cairn/v1/lessons/00000002-0000-4000-8000-000000000002", "/api/cairn/v1/lessons/00000001-0000-4000-8000-000000000001"]);
  await shoot(app, page, "sent-lessons-after");
  await page.getByTestId("sent-lessons-back").click();
  await expect(page.getByTestId("mcp-page")).toBeVisible();
});

test("“No lessons from this project”: the switch on the page; a solved error there drafts nothing and the session says so (light and dark)", async () => {
  current = await launch();
  const { app, page } = current;
  await catchUpForkBrowser(app);
  await addFakeAccount(page, fake);
  await openMcp(page);
  await signIn(app, page, "on");
  const folder = project();
  // A first session makes the project known.
  script(fake, [say("Hello.")]);
  await newSession(app, page, folder, "Say hello.");
  await expect(page.getByText("Hello.").first()).toBeVisible({ timeout: 60_000 });
  await openMcp(page);
  const projects = page.getByTestId("knowledge-projects");
  await projects.locator("summary").click();
  const row = projects.getByTestId("knowledge-project").first();
  await row.getByTestId("lessons-project-switch").click();
  await expect(row).toHaveAttribute("data-lessons", "off");
  await expect(row).toContainText("Cairn drafts and sends no lesson from this project.");
  await shoot(app, page, "project-lessons-off", projects);
  const g = flaky(folder, "gauge", "GA-4404", "gauge.flag");
  script(fake, [g.run, g.fix, g.run, say("The gauge check passes now.")]);
  await newSession(app, page, folder, "Make the gauge check pass.");
  await expect(page.getByText("The gauge check passes now.").first()).toBeVisible({ timeout: 60_000 });
  const note = page.locator('[data-testid="knowledge-state"][data-state="project_off"]');
  await expect(note).toContainText("no lessons from this project");
  await expect(page.getByTestId("draft-row")).toHaveCount(0);
  expect(upfork.lessonPosts()).toEqual([]);
  await shoot(app, page, "session-no-lessons", note);
});
