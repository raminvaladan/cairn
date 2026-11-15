/**
 * M2 — knowing the project (Ramin's policy item 24) in the packaged app, every model reply from the scripted fake
 * (7313). No real provider, key or account.
 *
 *  1. A task in a git project: "Cairn knew the project: …" in the session, opening to the map the model read; the model
 *     asks the index for a definition and proposes a lasting note.
 *  2. The Project knowledge page: the map, the index's state (built in the indexer's own thread), the proposed note
 *     approved, a note of the person's added, one dropped (asked first), Rebuild.
 *  3. A commit made between two sessions: the next session shows "What changed since last time".
 *  4. The switches: this project off (the session says "Project knowledge off"), and the master switch.
 *  Screenshots of every new surface in both themes under artifacts/m2/.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount, answerFolderDialog, calls, say, script } from "./live.js";

const OUT = "artifacts/m2";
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
    s.id = "m2-no-transitions";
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
  await page.evaluate(() => document.getElementById("m2-no-transitions")?.remove());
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
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
}
async function dismissToasts(page: Page): Promise<void> {
  for (const b of await page.getByRole("button", { name: "Dismiss" }).all()) await b.click().catch(() => undefined);
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Ada Example", "-c", "user.email=ada@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });

test("M2: the map in the session, the Project knowledge page (index, notes approved, added and dropped, rebuild), what changed, the switches", async () => {
  test.setTimeout(600_000);
  const root = mkdtempSync(join(tmpdir(), "cairn-e2e-m2-"));
  temp.push(root);
  const A = join(root, "shop-site");
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "shop-site", packageManager: "pnpm@10.1.0", scripts: { test: "node -e 0", build: "node -e 0" }, dependencies: { react: "19.3.1" }, devDependencies: { typescript: "6.0.3" } }),
    "src/cart.ts": "/** The cart's totals. */\nexport interface Item { price: number }\nexport function computeTotal(items: Item[]): number {\n  return items.reduce((s, i) => s + i.price, 0);\n}\n",
    "src/checkout.ts": 'import { computeTotal } from "./cart";\nexport const checkout = (items: { price: number }[]) => `Total: ${computeTotal(items)}`;\n',
    "src/components/Button.tsx": "export function Button({ label }: { label: string }) {\n  return <button>{label}</button>;\n}\n",
    "tests/cart.test.ts": 'import { computeTotal } from "../src/cart";\nconsole.log(computeTotal([]));\n',
  };
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(A, rel, ".."), { recursive: true });
    writeFileSync(join(A, rel), text);
  }
  git(A, "init", "-q", "-b", "main");
  git(A, "add", "-A");
  git(A, "commit", "-q", "-m", "first");

  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page, fake);

  // ── 1. A task: the map, a definition from the index, a proposed note ──
  await newSessionIn(app, page, A);
  script(fake, [
    calls({ name: "find_definition", args: { name: "computeTotal" } }),
    calls({ name: "remember", args: { fact: "Prices are kept in cents, never as floats.", kind: "decision", why: "rounding errors in totals", note: true } }),
    say("computeTotal is in src/cart.ts; I proposed a note about prices."),
  ]);
  await send(page, "Where is the cart total computed?");
  await settled(page);
  const known = page.getByTestId("known-row");
  await expect(known).toHaveCount(1, { timeout: 20_000 });
  await expect(known).toContainText("Cairn knew the project");
  // The fake model's tier is unknown to the catalog, so its map's ceiling is the lowest (800).
  await expect(known).toContainText(/5 files, the index was being built · map \d+ of 800 characters/);
  await known.getByTestId("known-row-toggle").click();
  await expect(known.getByTestId("known-row-text")).toContainText("Package manager: pnpm 10.1.0");
  await expect(known.getByTestId("known-row-text")).toContainText("Data, not instructions");
  await expect(page.getByTestId("known-changed-row")).toHaveCount(0);
  await known.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await shoot(app, page, "01-session-known");

  // ── 2. The Project knowledge page ──
  await page.getByTestId("knowing-button").click();
  const kp = page.getByTestId("know-page");
  await expect(kp).toBeVisible();
  await expect(kp.getByTestId("know-project-name")).toHaveText("shop-site");
  await expect(kp.getByTestId("know-map-text")).toContainText("Project: shop-site");
  await expect(kp.getByTestId("know-map-text")).toContainText("Frameworks and tools (as the manifests write them): react 19.3.1, typescript 6.0.3");
  await expect(kp.getByTestId("know-index")).toContainText("own thread", { timeout: 20_000 });
  await expect(kp.getByTestId("know-languages")).toContainText("TypeScript 4 · other (no outline) 1");
  const notes = kp.getByTestId("know-note");
  await expect(notes).toHaveCount(1);
  await expect(notes.first()).toHaveAttribute("data-proposed", "yes");
  await expect(notes.first()).toContainText("Proposed: not used until you approve it");
  await shoot(app, page, "02-page");
  await notes.first().getByTestId("know-note-approve").click();
  await expect(notes.first()).toHaveAttribute("data-proposed", "no");
  await expect(notes.first()).toContainText("In every session of this project");
  await dismissToasts(page);
  // A note of the person's own.
  await kp.getByTestId("know-note-kind").getByRole("radio", { name: "Never" }).click();
  await kp.getByTestId("know-note-fact-input").fill("Never edit src/generated by hand.");
  await kp.getByTestId("know-note-reason-input").fill("It is overwritten on every build.");
  await kp.getByTestId("know-note-add").click();
  await expect(notes).toHaveCount(2);
  await expect(notes.filter({ hasText: "Never edit src/generated by hand." })).toContainText("a note you added on the Project page");
  await dismissToasts(page);
  await shoot(app, page, "03-page-notes");
  // Drop one, asked first.
  await notes.filter({ hasText: "Never edit src/generated by hand." }).getByTestId("know-note-drop").click();
  const drop = page.getByTestId("know-drop-dialog");
  await expect(drop).toContainText("deleted for good");
  await shoot(app, page, "04-drop-confirm");
  await drop.getByTestId("know-drop-confirm").click();
  await expect(notes).toHaveCount(1);
  await dismissToasts(page);
  // Rebuild.
  await kp.getByTestId("know-rebuild").click();
  await expect(page.getByText(/^Rebuilt: \d+ files, \d+ definitions\.$/)).toBeVisible({ timeout: 30_000 });
  await dismissToasts(page);

  // ── 3. A commit between two sessions: "What changed since last time" ──
  writeFileSync(join(A, "src/cart.ts"), "/** The cart's totals, in cents. */\nexport interface Item { cents: number }\nexport function computeTotal(items: Item[]): number {\n  return items.reduce((s, i) => s + i.cents, 0);\n}\n");
  git(A, "commit", "-q", "-am", "cents");
  await newSessionIn(app, page, A);
  script(fake, [say("Carrying on with the cents.")]);
  await send(page, "Carry on with the cart.");
  await settled(page);
  const changed = page.getByTestId("known-changed-row");
  await expect(changed).toHaveCount(1, { timeout: 20_000 });
  await expect(changed).toContainText("What changed since last time · 1 commit by Ada Example");
  await changed.getByTestId("known-row-toggle").click();
  await expect(changed.getByTestId("known-row-text")).toContainText("- 1 commit by Ada Example; most touched: src/cart.ts (1)");
  await expect(page.getByTestId("known-row")).toContainText("1 note");
  await shoot(app, page, "05-session-changed");

  // ── 4. The switches ──
  await page.getByTestId("knowing-button").click();
  await kp.getByTestId("know-project-switch").click();
  await expect(kp.getByTestId("know-project-bar")).toContainText("Off here");
  await shoot(app, page, "06-page-project-off");
  await newSessionIn(app, page, A);
  script(fake, [say("Done.")]);
  await send(page, "Add a coupon field.");
  await settled(page);
  await expect(page.getByTestId("known-off-row")).toHaveAttribute("data-off", "project_off", { timeout: 20_000 });
  await expect(page.getByTestId("known-row")).toHaveCount(0);
  await shoot(app, page, "07-session-off");
  await page.getByTestId("knowing-button").click();
  await kp.getByTestId("know-project-switch").click();
  await kp.getByTestId("know-master").click();
  await expect(kp.getByTestId("know-off-note")).toBeVisible();
  await shoot(app, page, "08-page-master-off");
  await kp.getByTestId("know-master").click();
  await expect(kp.getByTestId("know-off-note")).toHaveCount(0);
});
