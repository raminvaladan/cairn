/**
 * M1 — Cairn's memory service in the packaged app, with every model reply from the scripted fake (7313). No real
 * provider, key or account.
 *
 *  1. A correction and a decision typed in a session of project A are filed by code at the end of the task; a session
 *     of project B shows "N memories were used" (the card), opening to the correction and why it came.
 *  2. The Memory page: the list with its sources, filters, edit, delete (asked first), forget a project (asked first,
 *     with its consequence); the person layer stays.
 *  3. The switches: master off (the page says so, a new session shows "Memory off"), and one project's switch off.
 *  Screenshots of every new surface in both themes under artifacts/m1/.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount, answerFolderDialog, say, script } from "./live.js";

const OUT = "artifacts/m1";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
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

/** The surface in both themes, captured by Electron with transitions off (LESSONS P11.2–3). */
async function shoot(app: CairnApp, page: Page, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.evaluate(() => {
    const s = document.createElement("style");
    s.id = "m1-no-transitions";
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
  await page.evaluate(() => document.getElementById("m1-no-transitions")?.remove());
}

async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId("session-status")).not.toHaveAttribute("data-state", "working", { timeout: 60_000 });
}
async function newSessionIn(app: CairnApp, page: Page, folder: string): Promise<void> {
  await answerFolderDialog(app, folder);
  await page.keyboard.press("Control+N");
  await page.getByTestId("empty-action").click();
  await expect(page.locator("#composer"), "the composer did not bind to the folder").not.toHaveAttribute("placeholder", /Open a folder first/, { timeout: 15_000 });
}
async function send(page: Page, text: string): Promise<void> {
  await page.locator("#composer").fill(text);
  await expect(page.getByTestId("send-button"), "the send button stayed disabled after the message was typed").toBeEnabled({ timeout: 10_000 });
  await page.getByTestId("send-button").click();
}
async function dismissToasts(page: Page): Promise<void> {
  for (const b of await page.getByRole("button", { name: "Dismiss" }).all()) await b.click().catch(() => undefined);
}

const CORRECTION = "No, not like that: always write greetings in British English.";
const DECISION = "Let's use Postgres for the guest book because the team already runs it.";

test("M1: corrections and decisions filed by code; “N memories were used” in another project; the Memory page (edit, delete, forget a project); the switches", async () => {
  test.setTimeout(600_000);
  const root = mkdtempSync(join(tmpdir(), "cairn-e2e-m1-"));
  temp.push(root);
  const A = join(root, "greeting-site");
  const B = join(root, "farewell-site");
  for (const f of [A, B]) {
    mkdirSync(f);
    writeFileSync(join(f, "package.json"), JSON.stringify({ name: f.endsWith("site") ? "m1-fixture" : "x", scripts: { test: "node -e 0" } }));
  }
  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page, fake);

  // A new installation can introduce its owner before any session has filed a memory.
  await page.getByTestId("memory-button").click();
  const initialMemory = page.getByTestId("memory-page");
  await initialMemory.getByTestId("profile-add").click();
  await page.getByTestId("profile-add-fact").fill("I design mobile apps.");
  await page.getByTestId("profile-add-save").click();
  const profile = initialMemory.getByTestId("memory-item").filter({ hasText: "I design mobile apps." });
  await expect(profile).toContainText("you entered this directly in your profile");
  await profile.getByTestId("memory-edit").click();
  await page.getByTestId("memory-edit-fact").fill("I design accessible mobile apps.");
  await page.getByTestId("memory-edit-save").click();
  const editedProfile = initialMemory.getByTestId("memory-item").filter({ hasText: "I design accessible mobile apps." });
  await expect(editedProfile).toBeVisible();
  await editedProfile.getByTestId("memory-delete").click();
  await page.getByTestId("memory-delete-confirm").click();
  await expect(editedProfile).toHaveCount(0);
  await dismissToasts(page);

  // ── 1. Project A: a task, the person's correction, a decision with its reason ──
  await newSessionIn(app, page, A);
  script(fake, [say("I wrote the greeting."), say("Understood: British English from now on."), say("Noted.")]);
  await send(page, "Write a short greeting for the home page.");
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
  await settled(page);
  await send(page, CORRECTION);
  await settled(page);
  await send(page, DECISION);
  await settled(page);
  const filed = page.getByTestId("memory-filed-row");
  await expect(filed.first()).toBeVisible({ timeout: 20_000 });
  await filed.nth(1).getByTestId("memory-row-toggle").click();
  await expect(filed.nth(1).getByTestId("memory-row-items")).toContainText(CORRECTION);
  await shoot(app, page, "01-session-filed");

  // ── Project B: the correction is on the card ──
  await newSessionIn(app, page, B);
  script(fake, [say("Here is the farewell.")]);
  await send(page, "Write a short farewell for the goodbye page.");
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
  await settled(page);
  const used = page.locator("[data-testid=memory-used-row][data-kind=card]");
  await expect(used).toHaveCount(1, { timeout: 20_000 });
  await expect(used).toContainText(/1 memory was used|memories were used/);
  await used.getByTestId("memory-row-toggle").click();
  await expect(used.getByTestId("memory-row-items")).toContainText(CORRECTION);
  await expect(used.getByTestId("memory-row-items")).toContainText("how you work");
  // The decision belongs to project A: never shown in B.
  await expect(used.getByTestId("memory-row-items")).not.toContainText("Postgres");
  await page.getByTestId("session-activity").getByRole("button", { name: "Current memory activity" }).click();
  await expect(page.getByTestId("session-activity")).toContainText("Current permitted sources");
  await page.getByTestId("session-activity").getByRole("button", { name: "Current memory activity" }).click();
  await shoot(app, page, "02-session-memories-used");

  // ── 2. The Memory page ──
  await page.getByTestId("memory-button").click();
  const mp = page.getByTestId("memory-page");
  await expect(mp).toBeVisible();
  const items = mp.getByTestId("memory-item");
  // The correction itself (the task it was typed in has a history record with the same words).
  const correction = mp.locator("[data-testid=memory-item][data-type=correction]");
  await expect(correction.filter({ hasText: CORRECTION })).toHaveCount(1);
  await expect(items.filter({ hasText: `Task: ${CORRECTION}` })).toHaveCount(1);
  await expect(items.filter({ hasText: "Postgres for the guest book" }).filter({ hasText: "Decision" })).toHaveCount(1);
  await expect(correction.filter({ hasText: CORRECTION })).toContainText("a correction you typed after the model's reply");
  await expect(mp.getByTestId("memory-warmup")).toHaveAttribute("aria-checked", "false");
  await mp.getByTestId("memory-warmup").click();
  await expect(mp.getByTestId("memory-warmup")).toHaveAttribute("aria-checked", "true");
  await mp.getByTestId("memory-warmup").click();
  await expect(mp.getByTestId("memory-warmup")).toHaveAttribute("aria-checked", "false");
  await shoot(app, page, "03-memory-page");
  // Filter by layer: only the person's.
  await mp.getByTestId("memory-layer").getByRole("radio", { name: /^You/ }).click();
  await expect(items).toHaveCount(1);
  await expect(items.first()).toHaveAttribute("data-layer", "person");
  await mp.getByTestId("memory-layer").getByRole("radio", { name: /^All/ }).click();
  // Search by words.
  await mp.getByTestId("memory-search").fill("guest book");
  await expect(items.filter({ hasText: "Postgres" }).first()).toBeVisible();
  await expect(correction).toHaveCount(0);
  await mp.getByTestId("memory-search").fill("");

  // Edit the correction.
  await correction.filter({ hasText: CORRECTION }).getByTestId("memory-edit").click();
  const edit = page.getByTestId("memory-edit-dialog");
  await expect(edit).toBeVisible();
  await edit.getByTestId("memory-edit-fact").fill("Write greetings in British English (colour, favourite).");
  await shoot(app, page, "04-memory-edit");
  await edit.getByTestId("memory-edit-save").click();
  await expect(edit).toHaveCount(0);
  await dismissToasts(page);
  const editedItem = items.filter({ hasText: "Write greetings in British English (colour, favourite)." });
  await expect(editedItem).toHaveCount(1);
  await expect(editedItem).toContainText("Edited by you");

  // Delete a history record, asked first.
  const history = items.filter({ hasText: "Task: Write a short farewell" });
  await expect(history).toHaveCount(1);
  await history.getByTestId("memory-delete").click();
  const del = page.getByTestId("memory-delete-dialog");
  await expect(del).toContainText("deleted for good");
  await shoot(app, page, "05-memory-delete-confirm");
  await del.getByTestId("memory-delete-confirm").click();
  await expect(items.filter({ hasText: "Task: Write a short farewell" })).toHaveCount(0);
  await dismissToasts(page);

  // Forget everything about project A, asked first with what it means.
  const projA = mp.locator("[data-testid=memory-project][data-project=greeting-site]");
  await expect(projA).toBeVisible();
  await projA.getByRole("button", { name: "Work and sharing" }).click();
  await expect(projA.getByTestId("project-activity")).toBeVisible();
  await expect(projA.getByTestId("project-activity")).toContainText("References");
  await shoot(app, page, "phase4-project-sharing");
  await projA.getByRole("button", { name: "Work and sharing" }).click();
  await projA.getByTestId("memory-forget-project").click();
  const forget = page.getByTestId("memory-forget-dialog");
  await expect(forget).toContainText("What Cairn remembers about you in every project stays");
  await shoot(app, page, "06-memory-forget-project");
  await forget.getByTestId("memory-forget-confirm").click();
  await expect(items.filter({ hasText: "Postgres" })).toHaveCount(0);
  await expect(items.filter({ hasText: "British English" })).toHaveCount(1);
  await dismissToasts(page);

  // ── 3. The switches ──
  await mp.getByTestId("memory-master").click();
  await expect(mp.getByTestId("memory-off-note")).toBeVisible();
  await shoot(app, page, "07-memory-off");
  await newSessionIn(app, page, B);
  script(fake, [say("Done.")]);
  await send(page, "Never use exclamation marks on this site.");
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
  await settled(page);
  await expect(page.getByTestId("memory-off-mark")).toHaveAttribute("data-off", "off");
  await expect(page.getByTestId("memory-filed-row")).toHaveCount(0);
  await expect(page.getByTestId("memory-used-row")).toHaveCount(0);
  await shoot(app, page, "08-session-memory-off");
  // Nothing was filed while it was off.
  await page.getByTestId("memory-button").click();
  await expect(mp.getByTestId("memory-item").filter({ hasText: "exclamation" })).toHaveCount(0);
  await mp.getByTestId("memory-master").click();
  await expect(mp.getByTestId("memory-off-note")).toHaveCount(0);
  // One project's switch off.
  const projB = mp.locator("[data-testid=memory-project][data-project=farewell-site]");
  await expect(projB).toBeVisible();
  await projB.getByTestId("memory-project-switch").click();
  await expect(projB).toContainText("memory off for this project");
  await shoot(app, page, "09-memory-project-off");
  await newSessionIn(app, page, B);
  script(fake, [say("Done.")]);
  await send(page, "Always end the farewell with a full stop.");
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
  await settled(page);
  await expect(page.getByTestId("memory-off-mark")).toHaveAttribute("data-off", "project_off");
  await expect(page.getByTestId("memory-used-row")).toHaveCount(0);
});
