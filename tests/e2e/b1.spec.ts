/**
 * B1 — the model picker marks a router's free model (L1's open question 1; THREAT-MODEL LIVE1): one plain line under
 * its name says a third party the person cannot see serves it and may keep prompts. A paid model of the same account
 * and a free model on the person's own machine carry no line. The account is the scripted fake (7313), added through
 * the window's bridge; its stored base address is then changed in the data folder to a router's (`router.example`,
 * reserved for examples, never contacted: the picker only reads it), and the app started again on that folder.
 * Screenshots in both themes under artifacts/b1/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { FAKE_KEY, seededDataDir } from "./live.js";

const OUT = "artifacts/b1";
const NOTE = "Free through a router: a third party you cannot see serves it and may keep your prompts.";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;

test.beforeAll(() => fake.start(7313));
test.afterAll(() => fake.stop());
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

async function shoot(app: CairnApp, page: Page, name: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.evaluate(() => {
    const s = document.createElement("style");
    s.id = "b1-no-transitions";
    s.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}";
    document.head.append(s);
  });
  for (const theme of ["light", "dark"] as const) {
    await app.evaluate(({ nativeTheme }, t) => {
      nativeTheme.themeSource = t;
    }, theme);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
    await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.waitForTimeout(300);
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
}

test("the picker says, under a router's free model, that a third party serves it and may keep prompts", async () => {
  test.setTimeout(240_000);
  const { dataDir } = seededDataDir(120);
  fake.load({
    dialect: "router",
    acceptKeys: [FAKE_KEY],
    models: [
      { id: "examplelab/example-coder:free", displayName: "Example Coder (free)", listing: { pricing: { prompt: "0", completion: "0" } } },
      { id: "examplelab/example-coder", displayName: "Example Coder", listing: { pricing: { prompt: "0.0000003", completion: "0.0000012" } } },
    ],
    turns: [],
  });
  current = await launch([], dataDir);
  const accountId = await current.page.evaluate(
    async (a) => {
      const r = await window.cairn.providers.add({ provider: "custom", format: "openai", label: "Router", baseUrl: a.url, apiKey: a.key });
      if (!r.ok || !r.outcome.ok) throw new Error(JSON.stringify(r));
      const set = await window.cairn.providers.setModels(r.outcome.account.id, ["examplelab/example-coder:free", "examplelab/example-coder"]);
      if (!set.ok) throw new Error(set.error);
      return r.outcome.account.id;
    },
    { url: fake.baseUrl, key: FAKE_KEY },
  );
  // On the fake's own address (this machine) the free model is not a third party's: no line.
  await current.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await current.page.getByTestId("model-picker").click();
  await expect(current.page.getByTestId("model-option-examplelab/example-coder:free")).toBeVisible();
  await expect(current.page.locator("[data-testid^=model-note-]")).toHaveCount(0);
  await current.page.keyboard.press("Escape");
  await closeApp(current.app);
  current = undefined;
  // The same account as a router on the internet would be stored (the picker reads only the address).
  const db = new DatabaseSync(join(dataDir, "cairn.db"));
  db.prepare("UPDATE provider_accounts SET base_url = ? WHERE id = ?").run("https://router.example/api/v1", accountId);
  db.close();
  current = await launch([], dataDir);
  const { app, page } = current;
  await page.getByTestId("model-picker").click();
  const free = page.getByTestId("model-option-examplelab/example-coder:free");
  await expect(free).toBeVisible();
  await expect(free.getByTestId("model-note-examplelab/example-coder:free")).toHaveText(NOTE);
  // The paid model of the same router carries no line; exactly one line in the list.
  await expect(page.getByTestId("model-option-examplelab/example-coder").getByTestId(/^model-note-/)).toHaveCount(0);
  await expect(page.locator("[data-testid^=model-note-]")).toHaveCount(1);
  // The line is inside the window and wraps rather than scrolling sideways.
  const box = await page.getByTestId("model-note-examplelab/example-coder:free").boundingBox();
  const width = await page.evaluate(() => document.documentElement.clientWidth);
  expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
  await page.getByRole("button", { name: "Free", exact: true }).click();
  await expect(free).toBeVisible();
  await expect(page.getByTestId("model-option-examplelab/example-coder")).toHaveCount(0);
  await page.getByRole("button", { name: "All models" }).click();
  await shoot(app, page, "01-picker-router-free-model");
});
