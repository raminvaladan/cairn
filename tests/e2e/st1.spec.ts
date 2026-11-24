/**
 * ST1 on the packaged app (Ramin's items 30 and 31, and the Cairn side of U1d), through the real window, main and
 * core. Four sessions are written into a fresh data folder before launch (one pinned); Cairn's clock for the automatic
 * archive comes from a file the test writes (`CAIRN_E2E_CLOCK_FILE`), never from the system's.
 *
 * Old sessions: archive by right-click (out of the list, found by search and marked), restore, pin from the row's
 * menu, delete for ever with its question; then 31 days later by the test's clock the untouched one is archived by
 * Cairn and the pinned ones stay. Settings: the sections and the search, a locked setting with its reason, a project's
 * own value winning over the general one, export (the file holds no key) then import, and a file that tries to loosen
 * a rule, refused line by line. Sent lessons: Publish against the fake UpFork, first refused by the kill switch in
 * UpFork's own words, then published with its number. Every state is captured light then dark (artifacts/st1/).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openAndMigrate, SettingsService } from "@cairn/db";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { FAKE_KEY, addFakeAccount, seedSession } from "./live.js";
import { UpForkFake } from "./upfork-fake.js";

const OUT = "artifacts/st1";
const DAY = 86_400_000;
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
  delete process.env["CAIRN_E2E_CLOCK_FILE"];
});
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  for (const d of temp.splice(0)) rmSync(d, { recursive: true, force: true });
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

async function setTheme(app: CairnApp, page: Page, theme: "light" | "dark"): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
}

async function capture(app: CairnApp, file: string): Promise<void> {
  const png = await bounded(`capture ${file}`, 20_000, () =>
    app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
      return (await win?.webContents.capturePage())?.toPNG().toString("base64");
    }),
  );
  if (!png) throw new Error("no capture");
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, file), Buffer.from(png, "base64"));
}

async function catchBrowser(app: CairnApp): Promise<void> {
  await app.evaluate((electron) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    (electron as unknown as { shell: { openExternal: (url: string) => Promise<void> } }).shell.openExternal = async (url: string) => {
      g.__opened.push(url);
    };
  });
}

/** The system's save and open dialogs, answered by the test (main calls them through the module at call time). */
async function answerFileDialogs(app: CairnApp, save: string, open: string): Promise<void> {
  await app.evaluate(
    (electron, f) => {
      const dialog = (electron as unknown as { dialog: { showSaveDialog: unknown; showOpenDialog: unknown } }).dialog;
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: f.save });
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f.open] });
    },
    { save, open },
  );
}

/** Four sessions in four projects, the first pinned; written before launch with the shapes the core writes. */
function seed(dataDir: string): Record<"sync" | "login" | "notes" | "trial", string> {
  const ids = {} as Record<"sync" | "login" | "notes" | "trial", string>;
  const rows: [keyof typeof ids, string, string][] = [
    ["sync", "Add offline sync to the editor", "notes-app"],
    ["login", "Fix the login page focus", "shop-front"],
    ["notes", "Write the release notes", "docs-site"],
    ["trial", "Try a canvas renderer", "sketch-lab"],
  ];
  for (const [key, title, name] of rows) {
    const folder = join(dataDir, `project-${name}`);
    ids[key] = seedSession(dataDir, { events: 24, title, folder }).sessionId;
    const opened = openAndMigrate(join(dataDir, "cairn.db"));
    try {
      const env = opened.repos.sessions.get(ids[key])!.environmentId!;
      opened.repos.environments.rename(env, name);
    } finally {
      opened.db.close();
    }
  }
  const opened = openAndMigrate(join(dataDir, "cairn.db"));
  try {
    new SettingsService(opened.db).set("sidebar.pinned", [ids.sync]);
  } finally {
    opened.db.close();
  }
  return ids;
}

const row = (page: Page, id: string) => page.locator(`[data-testid=session-row][data-session="${id}"]`).first();

test("ST1 in the packaged app: old sessions, the settings window, the settings file, Publish", async () => {
  test.setTimeout(420_000);
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-st1-"));
  const work = mkdtempSync(join(tmpdir(), "cairn-e2e-st1-files-"));
  temp.push(dataDir, work);
  const ids = seed(dataDir);
  const clock = join(work, "clock.txt");
  writeFileSync(clock, "");
  process.env["CAIRN_E2E_CLOCK_FILE"] = clock;
  current = await launch([], dataDir);
  const { app, page } = current;
  const both = async (name: string) => {
    for (const theme of ["light", "dark"] as const) {
      await setTheme(app, page, theme);
      await page.waitForTimeout(400);
      await capture(app, `${theme}-${name}.png`);
    }
  };
  await addFakeAccount(page, fake);
  await catchBrowser(app);
  const list = page.getByTestId("session-list");
  await expect(list.getByTestId("session-row")).toHaveCount(5, { timeout: 30_000 }); // four, the pinned one twice
  await expect(page.getByTestId("pinned-list").getByTestId("session-row")).toHaveCount(1);

  // ── 31.1: archive by right-click; out of the list; found by search, marked; restored ──
  await row(page, ids.login).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Actions for Fix the login page focus" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText(["Pin to the top", "Archive", "Delete for ever…"]);
  await menu.getByRole("menuitem", { name: "Archive" }).click();
  await expect(row(page, ids.login)).toHaveCount(0);
  await expect(page.getByTestId("archived-count")).toHaveText("1 archived session: search finds them.");
  await page.getByTestId("session-search").fill("login");
  await expect(row(page, ids.login)).toBeVisible();
  await expect(row(page, ids.login).getByTestId("archived-mark")).toHaveText("Archived");
  await both("01-archived-found-by-search");
  await row(page, ids.login).click({ button: "right" });
  await page.getByRole("menu", { name: "Actions for Fix the login page focus" }).getByRole("menuitem", { name: "Restore to the sidebar" }).click();
  await expect(row(page, ids.login).getByTestId("archived-mark")).toHaveCount(0);
  await page.getByTestId("session-search").fill("");
  await expect(page.getByTestId("archived-count")).toHaveCount(0);

  // ── 31.3: pin from the row's menu button (keyboard and mouse reach it as well as a right-click) ──
  await row(page, ids.notes).hover();
  await row(page, ids.notes).locator("xpath=..").getByTestId("session-row-menu").click();
  await page.getByRole("menu", { name: "Actions for Write the release notes" }).getByRole("menuitem", { name: "Pin to the top" }).click();
  await expect(page.getByTestId("pinned-list").getByTestId("session-row")).toHaveCount(2);

  // ── 31.4: delete for ever, with the question that says what it does; the memory is untouched (the loop proof) ──
  await row(page, ids.trial).click({ button: "right" });
  await page.getByRole("menu", { name: "Actions for Try a canvas renderer" }).getByRole("menuitem", { name: "Delete for ever…" }).click();
  const del = page.getByTestId("delete-session-dialog");
  await expect(del).toContainText("cannot be brought back");
  await expect(del).toContainText("what Cairn learned from it stays in Memory");
  await both("02-delete-question");
  await del.getByTestId("delete-session-confirm").click();
  await expect(del).toHaveCount(0);
  await expect(row(page, ids.trial)).toHaveCount(0);
  await page.getByTestId("session-search").fill("canvas");
  await expect(page.getByText("No session matches “canvas”.")).toBeVisible();
  await page.getByTestId("session-search").fill("");

  // ── 31.2: 31 days later by the test's clock: the untouched session is archived by Cairn; the pinned stay ──
  writeFileSync(clock, new Date(Date.now() + 31 * DAY).toISOString());
  await page.reload();
  await expect(page.getByTestId("archived-count")).toHaveText("1 archived session: search finds them.", { timeout: 30_000 });
  await expect(row(page, ids.login)).toHaveCount(0);
  await expect(page.getByTestId("pinned-list").getByTestId("session-row")).toHaveCount(2);
  await page.getByTestId("session-search").fill("login");
  await expect(row(page, ids.login).getByTestId("archived-mark")).toBeVisible();
  await both("03-archived-by-cairn-after-31-days");
  await page.getByTestId("session-search").fill("");

  // ── 30: the settings window: sections at the side, the search ──
  await page.keyboard.press("Control+Comma");
  const settings = page.getByTestId("settings-dialog");
  await expect(settings).toBeVisible();
  const nav = page.getByTestId("settings-nav");
  await expect(nav.getByRole("button")).toHaveText(["Account", "Models and keys", "Appearance", "How the model works", "Knowledge and lessons", "Memory", "Project knowledge", "Skills", "MCP servers", "Notifications", "Old sessions", "Network", "App", "Privacy and your data"]);
  await expect(settings.getByTestId("setting-account")).toHaveCount(1); // the fake provider's key, listed
  await both("04-settings");
  await page.getByTestId("settings-search").fill("archive");
  await expect(settings.getByTestId("setting-row")).toHaveCount(1);
  await expect(settings.getByTestId("setting-row")).toHaveAttribute("data-setting", "auto-archive");
  await expect(nav.getByRole("button")).toHaveText(["Old sessions"]);
  await expect(page.getByTestId("setting-auto-archive").getByRole("radio", { checked: true })).toHaveAttribute("data-option", "30");
  await both("05-search");

  // A locked setting shows its lock and why (item 20).
  await page.getByTestId("settings-search").fill("deleting publishing");
  const locked = settings.locator("[data-setting=never-assumed]");
  await expect(locked).toHaveAttribute("data-locked", "true");
  await expect(locked.getByTestId("setting-locked")).toContainText("A setting may only make Cairn stricter than its own rule");
  await page.getByTestId("settings-search").fill("large");
  const large = settings.locator("[data-setting=large]");
  await expect(large.getByTestId("setting-locked")).toContainText("higher numbers are not offered");
  await expect(page.getByTestId("setting-large-criteria").getByRole("radio")).toHaveText(["1", "2", "3", "4 (Cairn's)"]);
  await both("06-locked-settings");

  // A project's own value wins over the general one, and the page says so.
  await page.getByTestId("settings-search").fill("memory");
  await page.getByTestId("settings-project").click();
  await page.getByRole("option", { name: /notes-app/ }).click();
  const memory = settings.locator("[data-setting=memory]");
  await expect(memory.getByTestId("setting-memory")).toHaveAttribute("aria-checked", "true", { timeout: 20_000 });
  await expect(memory.getByTestId("setting-wins")).toHaveText("On for notes-app: it follows the general switch.");
  await memory.getByTestId("setting-memory-project").click();
  await expect(memory.getByTestId("setting-wins")).toHaveText("Off for notes-app: this project's own switch wins over the general one.");
  await expect(memory.getByTestId("setting-memory")).toHaveAttribute("aria-checked", "true");
  await both("07-project-value-wins");

  // ── 30: export, then import; the file holds no key ──
  const saved = join(work, "cairn-settings.json");
  await answerFileDialogs(app, saved, saved);
  await page.getByTestId("settings-search").fill("archive");
  await page.getByTestId("setting-auto-archive").getByRole("radio", { name: "60", exact: true }).click();
  await page.getByTestId("settings-search").fill("settings file");
  await page.getByTestId("setting-export").click();
  await expect.poll(() => existsSync(saved), { timeout: 20_000 }).toBe(true);
  // Let the export notice clear its file path before any screenshot. A click outside Settings closes the dialog.
  const exported = page.getByRole("status").filter({ hasText: "Saved to" });
  await expect(exported).toContainText("It holds no key, sign-in or account.");
  await expect(exported).toHaveCount(0);
  await expect(settings).toBeVisible();
  const text = readFileSync(saved, "utf8");
  const file = JSON.parse(text) as { kind: string; general: Record<string, unknown>; projects: { name: string; settings: Record<string, unknown> }[] };
  expect(file.kind).toBe("cairn-settings");
  expect(file.general["sessions.autoArchiveDays"]).toBe(60);
  expect(file.projects).toEqual([expect.objectContaining({ name: "notes-app", settings: { memory: false } })]);
  for (const secret of [FAKE_KEY, "PLACEHOLDER", "secret_ref", "upfork.account", "github.account"]) expect(text).not.toContain(secret);
  // Changed here, then read back from the file.
  await page.getByTestId("settings-search").fill("archive");
  await page.getByTestId("setting-auto-archive").getByRole("radio", { name: "7 days", exact: true }).click();
  await page.getByTestId("settings-search").fill("settings file");
  await page.getByTestId("setting-import").click();
  await expect(page.getByTestId("setting-import-report")).toContainText("applied", { timeout: 20_000 });
  await page.getByTestId("settings-search").fill("archive");
  await expect(page.getByTestId("setting-auto-archive").getByRole("radio", { checked: true })).toHaveAttribute("data-option", "60");
  // A file that tries to loosen a rule, or to bring an account: refused, each said.
  const loose = join(work, "loose.json");
  writeFileSync(loose, JSON.stringify({ kind: "cairn-settings", version: 1, exportedAt: "2026-11-21T00:00:00.000Z", general: { "contract.large.criteria": 9, "github.account": { login: "someone" }, "learning.mode": false }, projects: [] }));
  await answerFileDialogs(app, saved, loose);
  await page.getByTestId("settings-search").fill("settings file");
  await page.getByTestId("setting-import").click();
  const report = page.getByTestId("setting-import-report");
  await expect(report).toContainText("1 setting applied, 2 not.", { timeout: 20_000 });
  await expect(report).toContainText("contract.large.criteria: Its value is outside what this setting allows here, so Cairn kept its own.");
  await expect(report).toContainText("github.account: Not a setting Cairn imports. Keys, sign-ins and accounts never travel in this file.");
  await both("08-import-refused");
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(settings).toHaveCount(0);

  // ── U1d: Publish a waiting lesson on the author's click, against the fake UpFork ──
  await page.getByTestId("mcp-button").click();
  await expect(page.getByTestId("mcp-page")).toBeVisible();
  await page.getByTestId("upfork-signin").first().click();
  await expect(page.getByTestId("upfork-signin-dialog")).toBeVisible();
  let authorize = "";
  await expect
    .poll(async () => (authorize = (await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.at(-1))) ?? ""), { timeout: 20_000 })
    .toMatch(/\/oauth\/authorize\?/);
  expect((await fetch(upfork.consent(authorize))).status).toBe(200);
  await expect(page.getByTestId("upfork-account")).toHaveAttribute("data-state", "signed_in", { timeout: 30_000 });
  const q = page.getByTestId("sharing-question");
  await expect(q).toBeVisible({ timeout: 20_000 });
  await q.getByTestId("sharing-choice-off").click();
  await q.getByTestId("sharing-save").click();
  await expect(q).toBeHidden({ timeout: 20_000 });
  upfork.intake.push({ id: "00000001-0000-4000-8000-000000000001", key: "seed-key-st1", state: "waiting", number: null, title: "The gauge check needs gauge.flag before it passes", rule: "If you see X, do Y.", topic: "testing", publish: false, takenOffAt: null, body: { appVersion: "0.1.0", model: "fake-model" } });
  upfork.intakePublish = false;
  await page.getByTestId("sent-lessons-open").click();
  const lesson = page.getByTestId("sent-lesson");
  await expect(lesson).toHaveCount(1, { timeout: 20_000 });
  await lesson.getByTestId("sent-lesson-publish").click();
  const ask = page.getByTestId("sent-lesson-publish-confirm");
  await expect(ask).toContainText("in your name");
  expect(upfork.log.filter((r) => r.path.endsWith("/publish"))).toEqual([]); // nothing before the click
  await ask.getByTestId("sent-lesson-publish-yes").click();
  await expect(lesson.getByTestId("sent-lesson-refused")).toHaveText("UpFork isn't publishing lessons from Cairn right now, so it was saved as a draft: publish it yourself at upfork.dev/account/lessons, where it waits.", { timeout: 20_000 });
  await expect(lesson).toHaveAttribute("data-state", "waiting");
  await both("09-publish-refused-by-the-kill-switch");
  upfork.intakePublish = true;
  await lesson.getByTestId("sent-lesson-publish").click();
  await ask.getByTestId("sent-lesson-publish-yes").click();
  await expect(lesson).toHaveAttribute("data-state", "published", { timeout: 20_000 });
  await expect(lesson).toContainText("L-STAA");
  expect(upfork.log.filter((r) => r.path.endsWith("/publish")).map((r) => r.json)).toEqual([{ appVersion: expect.any(String) }, { appVersion: expect.any(String) }]);
  await both("10-published");
});
