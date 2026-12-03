/**
 * P14b — staying alive, in the packaged app (Ramin's decision of 2026-11-13). Every model reply from the scripted fake
 * (7313); "the internet" is a tiny local server on 7312 that the core's internet check is pointed at
 * (`CAIRN_INTERNET_PROBE`), so "no internet" and "this provider not answering" can both be made. No real provider,
 * key or address is reached.
 *
 *  1. A cut while the model is answering: "Waiting for the connection" with its four parts, the indicator's three
 *     states (connected; the provider not answering; no internet), resumed by itself, the card's pause.
 *  2. The provider refusing this network (403): named with its status; a network change (raised as main raises it)
 *     resumes it. Keep-awake shown where the task starts.
 *  3. A sign-in that ends mid-task: "Waiting for you to sign in again"; the key entered in the banner resumes it.
 *  4. Two rewritten warnings, after (this build); `P14B_BEFORE=1` with `CAIRN_E2E_EXE` on the P14 build takes "before".
 * Screenshots of each in both themes under artifacts/p14b/.
 */
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { FAKE_KEY, addFakeAccount, answerFolderDialog, calls, say, script, type Turn } from "./live.js";

const OUT = "artifacts/p14b";
const BEFORE = process.env["P14B_BEFORE"] === "1";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
const temp: string[] = [];
let internet: Server | undefined;

async function internetUp(): Promise<void> {
  if (internet) return;
  const s = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((r) => s.listen(7312, "127.0.0.1", () => r()));
  internet = s;
}
async function internetDown(): Promise<void> {
  const s = internet;
  internet = undefined;
  if (s) await new Promise<void>((r) => s.close(() => r()));
}

test.beforeAll(async () => {
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/";
  await fake.start(7313);
  await internetUp();
});
test.afterAll(async () => {
  await fake.stop();
  await internetDown();
});
test.afterEach(async () => {
  await fake.restore();
  fake.blockedHere = false;
  await internetUp();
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

async function throttling(app: CairnApp, on: boolean): Promise<void> {
  await app.evaluate((electron, value) => {
    type Win = { webContents: { getURL(): string; setBackgroundThrottling(on: boolean): void; invalidate(): void } };
    const win = (electron as unknown as { BrowserWindow: { getAllWindows(): Win[] } }).BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
    win?.webContents.setBackgroundThrottling(value);
    if (!value) win?.webContents.invalidate();
  }, on);
}

/** The window in both themes, captured by Electron with transitions off (LESSONS P11.2–3, P14.4). */
async function shoot(app: CairnApp, page: Page, name: string, at?: Locator): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.evaluate(() => {
    const s = document.createElement("style");
    s.id = "p14b-no-transitions";
    s.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}";
    document.head.append(s);
  });
  if (at) await at.scrollIntoViewIfNeeded();
  await throttling(app, false);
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
  await throttling(app, true);
  await page.evaluate(() => document.getElementById("p14b-no-transitions")?.remove());
}

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-p14b-"));
  temp.push(dir);
  // Not an empty project, so the architecture gate (D-P13-02) leaves writing open.
  writeFileSync(join(dir, "README.md"), "# A small project\n");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "values.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "small", private: true }, null, 2));
  return dir;
}

async function newSessionIn(app: CairnApp, page: Page, folder: string): Promise<void> {
  await answerFolderDialog(app, folder);
  await page.keyboard.press("Control+N");
  await page.getByTestId("empty-action").click();
  await expect(page.locator("#composer"), "the composer did not bind to the folder").not.toHaveAttribute("placeholder", /Open a folder first/, { timeout: 15_000 });
  await page.getByTestId("model-picker").click();
  await page.getByTestId("model-option-fake-model").click();
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-accept_edits").click();
}
async function send(page: Page, text: string): Promise<void> {
  await page.locator("#composer").fill(text);
  await expect(page.getByTestId("send-button"), "the send button stayed disabled after the message was typed").toBeEnabled({ timeout: 10_000 });
  await page.getByTestId("send-button").click();
}
/** Waits until the fake has received `n` chat requests since its script was loaded. */
async function chats(n: number): Promise<void> {
  await expect.poll(() => fake.requests.filter((r) => r.method === "POST").length, { timeout: 60_000 }).toBeGreaterThanOrEqual(n);
}
const held = (t: Turn): Turn => ({ ...t, delivery: { headersDelayMs: 6_000 } });
const write = (path: string, content: string) => calls({ name: "write_file", args: { path, content } });

test("P14b: a cut while the model answers waits visibly, the indicator's three states, resumed by itself, and the card's pause", async () => {
  test.skip(BEFORE, "after-only");
  test.setTimeout(600_000);
  const folder = project();
  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page, fake);
  const state = page.getByTestId("connection-state");
  await page.getByTestId("connection-check").click();
  await expect(state).toHaveAttribute("data-state", "connected", { timeout: 30_000 });
  await newSessionIn(app, page, folder);
  // The keep-awake setting, where a long task starts (off by default).
  const awake = page.getByTestId("keep-awake-toggle");
  await expect(awake).toHaveAttribute("aria-pressed", "false");
  await shoot(app, page, "01-indicator-connected-and-keep-awake", state);

  script(fake, [held(say("never delivered: the path closes while this is on its way")), write("notes.md", "# Notes\n\nWritten after the cut.\n"), say("Wrote notes.md after the connection came back.")]);
  await send(page, "Write notes.md with a heading.");
  await chats(1);
  await fake.cut();
  const banner = page.getByTestId("turn-activity");
  await expect(banner).toContainText("Reconnecting", { timeout: 60_000 });
  await banner.getByRole("button", { name: "Activity details" }).click();
  const history = page.getByTestId("activity-history");
  await history.locator("summary").first().click();
  const warning = history.locator('[data-notice="connection"]').first();
  await warning.locator("summary").click();
  await expect(warning).toContainText("The connection to Fake provider was lost");
  await expect(warning.getByTestId("notice-parts")).toContainText("sends the same request again the moment the connection is back");
  // The internet answers (7312) while the provider does not: the indicator says which.
  await expect(state).toHaveAttribute("data-state", "provider", { timeout: 30_000 });
  await expect(state).toContainText("Fake provider not answering");
  await shoot(app, page, "02-waiting-for-the-connection", banner);
  const chatsWhileCut = fake.history.filter((r) => r.method === "POST").length;

  // No internet at all.
  await internetDown();
  await page.getByTestId("connection-check").click();
  await expect(state).toHaveAttribute("data-state", "no_internet", { timeout: 30_000 });
  await shoot(app, page, "03-indicator-no-internet", state);
  await page.waitForTimeout(4_000);
  expect(fake.history.filter((r) => r.method === "POST").length, "no model request while the path is closed").toBe(chatsWhileCut);

  // The path opens: the work goes on by itself.
  await internetUp();
  await fake.restore();
  const card = page.getByTestId("proof-card").last();
  await expect(card).toBeVisible({ timeout: 120_000 });
  // The activity slot stays reserved to keep the composer from jumping; its live label and history action clear.
  await expect(banner).toBeVisible();
  await expect(banner.getByRole("status")).toBeEmpty();
  await expect(banner.getByRole("button", { name: "Activity details" })).toHaveCount(0);
  await expect(banner).not.toContainText(/reconnect|waiting/i);
  const pauses = card.getByTestId("proof-pauses");
  await expect(pauses).toHaveAttribute("data-count", "1");
  await expect(pauses).toContainText(/^Waited once for the connection, \d+ s in all; the work went on by itself each time\.$/);
  await expect(state).toHaveAttribute("data-state", "connected", { timeout: 30_000 });
  await page.getByRole("button", { name: "Session details", exact: true }).click();
  await page.getByRole("tab", { name: "Output" }).click();
  const recoveredHistory = page.getByTestId("activity-history");
  await recoveredHistory.locator("summary").first().click();
  await expect(recoveredHistory.locator('[data-row="notice"][data-notice="connection"]').last()).toContainText("The connection is back after");
  await shoot(app, page, "04-card-with-its-pause", card);
});

test("P14b: the provider refuses this network (403): named, waiting, resumed when the network changes; then a sign-in that ends mid-task", async () => {
  test.skip(BEFORE, "after-only");
  test.setTimeout(600_000);
  const folder = project();
  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page, fake);
  await newSessionIn(app, page, folder);

  script(fake, [say("Answered once the network changed.")]);
  fake.blockedHere = true;
  await send(page, "Say hello.");
  const activity = page.getByTestId("turn-activity");
  await expect(activity).toContainText("Provider refused this network", { timeout: 60_000 });
  await activity.getByRole("button", { name: "Activity details" }).click();
  const history = page.getByTestId("activity-history");
  await history.locator("summary").first().click();
  const warning = history.locator('[data-notice="connection"]').last();
  await warning.locator("summary").click();
  await expect(warning).toContainText("Fake provider refused the request from this network (403).");
  await expect(warning.getByTestId("notice-parts")).toContainText("does not serve this country or region");
  const state = page.getByTestId("connection-state");
  await expect(state).toContainText("Fake provider refuses this network", { timeout: 30_000 });
  await shoot(app, page, "05-provider-refusing-this-network", activity);
  // A VPN switched: the provider serves the new address, and the OS's network change reaches main.
  fake.blockedHere = false;
  await app.evaluate(({ app: a }) => {
    (a as unknown as { emit(e: string, k: string): void }).emit("cairn-network", "changed");
  });
  await expect(page.locator('[data-row="assistant"]').last()).toContainText("Answered once the network changed.", { timeout: 60_000 });
  await expect(activity.getByRole("status")).toBeEmpty();
  await expect(activity.getByRole("button", { name: "Activity details" })).toHaveCount(0);

  // The key is revoked mid-task: waiting for the person, not retried.
  const NEW_KEY = "PLACEHOLDER-p14b-new-key-not-real";
  script(fake, [say("Carried on after the sign-in.")]);
  fake.setKeys(["PLACEHOLDER-someone-else"]);
  await page.getByRole("button", { name: "Close Session details (Ctrl+J)" }).click();
  await send(page, "Say hello again.");
  const banner = page.getByTestId("connection-waiting");
  await expect(banner).toHaveAttribute("data-reason", "sign_in", { timeout: 60_000 });
  await expect(banner).toContainText("Waiting for you to sign in again");
  await expect(banner).toContainText("Fake provider did not accept the key for this account (401).");
  await shoot(app, page, "06-waiting-for-sign-in", banner);
  fake.setKeys([FAKE_KEY, NEW_KEY]);
  await banner.getByTestId("sign-in-key").fill(NEW_KEY);
  await banner.getByTestId("sign-in-again").click();
  await expect(page.locator('[data-row="assistant"]').last()).toContainText("Carried on after the sign-in.", { timeout: 60_000 });
  await expect(banner).toBeHidden();
});

test("P14b: two rewritten warnings (quota; a closed path), in this build or, with P14B_BEFORE=1, the P14 build", async () => {
  test.setTimeout(600_000);
  const tag = BEFORE ? "before" : "after";
  const folder = project();
  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page, fake);
  await newSessionIn(app, page, folder);

  // 1. Quota spent: a negative answer.
  script(fake, [{ reply: { kind: "error", error: "quota" } }]);
  await send(page, "Write a short note.");
  const failed = page.locator('[data-row="notice"][data-notice="failed"]').last();
  await expect(failed).toBeVisible({ timeout: 60_000 });
  if (!BEFORE) {
    await expect(failed).toContainText("Fake provider says this account's credit or quota is used up.");
    await expect(failed.getByTestId("notice-parts")).toContainText("does not retry, because waiting does not bring credit back");
    await expect(failed.getByTestId("notice-parts")).toContainText("Add credit with the provider");
  }
  await shoot(app, page, `07-${tag}-quota`, failed);

  // 2. The path closes: before, it stopped after its retries; after, it waits.
  script(fake, [held(say("never delivered")), say("Done after the cut.")]);
  await send(page, "Try again.");
  await chats(1);
  await fake.cut();
  if (BEFORE) {
    await expect(page.locator('[data-row="notice"][data-notice="failed"]').nth(1)).toBeVisible({ timeout: 120_000 });
    await shoot(app, page, `08-${tag}-closed-path`, page.locator('[data-row="notice"][data-notice="failed"]').last());
  } else {
    const banner = page.getByTestId("turn-activity");
    await expect(banner).toContainText("Reconnecting", { timeout: 60_000 });
    await shoot(app, page, `08-${tag}-closed-path`, banner);
    await fake.restore();
    await expect(page.locator('[data-row="assistant"]').last()).toContainText("Done after the cut.", { timeout: 120_000 });
  }
});
