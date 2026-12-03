/**
 * L1 — the window with the scripted fake standing in for an OpenRouter-style router (numes.ai's shapes, read
 * 2026-11-17): the provider answers "503 no provider is available" several times, then the model reasons and works.
 * What it proves in the packaged app: "Waiting for the provider" with its four parts while the session waits, resumed
 * by itself; the reasoning shown as thinking; and a free model's cost shown as free ("Free this session ($0.00)"), not
 * "Cost unknown", although its passport has no price (the provider's own `usage.cost` of 0 decides). No real provider,
 * key or address: the fake on 7313, "the internet" on 7312. Screenshots in both themes under artifacts/l1/.
 */
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { FAKE_KEY, addFakeAccount, answerFolderDialog, type Turn } from "./live.js";

const OUT = "artifacts/l1";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
const temp: string[] = [];
let internet: Server | undefined;

test.beforeAll(async () => {
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/";
  await fake.start(7313);
  const s = createServer((_req, res) => res.end("ok"));
  await new Promise<void>((r) => s.listen(7312, "127.0.0.1", () => r()));
  internet = s;
});
test.afterAll(async () => {
  await fake.stop();
  const s = internet;
  internet = undefined;
  if (s) await new Promise<void>((r) => s.close(() => r()));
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
    s.id = "l1-no-transitions";
    s.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}";
    document.head.append(s);
  });
  if (at) await at.scrollIntoViewIfNeeded();
  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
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
  await setTheme(app, page, "light");
  await page.evaluate(() => document.getElementById("l1-no-transitions")?.remove());
}

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-l1-"));
  temp.push(dir);
  writeFileSync(join(dir, "README.md"), "# A small project\n");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "values.ts"), "export const a = 1;\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "small", private: true }, null, 2));
  return dir;
}

test("L1: a router's 503 'no provider is available' waits for the provider and resumes; reasoning shown as thinking; a free model's cost reads free", async () => {
  test.setTimeout(600_000);
  const folder = project();
  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page, fake);
  await answerFolderDialog(app, folder);
  await page.keyboard.press("Control+N");
  await page.getByTestId("empty-action").click();
  await expect(page.locator("#composer"), "the composer did not bind to the folder").not.toHaveAttribute("placeholder", /Open a folder first/, { timeout: 15_000 });
  await page.getByTestId("model-picker").click();
  await page.getByTestId("model-option-fake-model").click();
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-accept_edits").click();

  // The runner's own four quick attempts fail, then the session waits (5 s, then 8 s) and sends the same request again;
  // the third round's first attempt is answered. Each turn is free (`usage.cost` 0) and the passport has no price.
  const busy: Turn = { reply: { kind: "error", error: "provider_unavailable" } };
  fake.load({
    dialect: "router",
    acceptKeys: [FAKE_KEY],
    models: [{ id: "fake-model" }, { id: "fake-other" }],
    turns: [
      ...Array.from({ length: 8 }, () => busy),
      { reply: { kind: "tool_calls", thinking: "The person wants a notes file. I will write it with one heading.", calls: [{ name: "write_file", arguments: JSON.stringify({ path: "notes.md", content: "# Notes\n" }), id: "call_l1_1" }] }, cost: 0 },
      { reply: { kind: "text", text: "Wrote notes.md with one heading." }, cost: 0 },
    ],
  });
  await page.locator("#composer").fill("Write notes.md with a heading.");
  await expect(page.getByTestId("send-button")).toBeEnabled({ timeout: 10_000 });
  await page.getByTestId("send-button").click();

  const banner = page.getByTestId("turn-activity");
  await expect(banner).toBeVisible({ timeout: 60_000 });
  await expect(banner).toContainText("Provider unavailable · retrying (wait 1)");
  await banner.getByRole("button", { name: "Activity details" }).click();
  const history = page.getByTestId("activity-history");
  await history.locator("summary").first().click();
  const warning = history.locator('[data-notice="connection"]').first();
  await warning.locator("summary").click();
  await expect(warning).toContainText("Fake provider has no model server available for this request right now (503 provider_unavailable).");
  await expect(warning.getByTestId("notice-parts")).toContainText("sends the same request again by itself");
  await shoot(app, page, "01-waiting-for-the-provider", banner);

  const card = page.getByTestId("proof-card").last();
  await expect(card).toBeVisible({ timeout: 120_000 });
  await expect(banner.getByRole("status")).toBeEmpty();
  await expect(card.getByTestId("proof-pauses")).toContainText(/^Waited (once|twice|\d+ times) for the provider/);
  const thinking = page.locator('[data-row="thinking"]').last();
  await expect(thinking).toBeVisible();
  await thinking.locator("summary").click();
  await expect(thinking).toContainText("The person wants a notes file. I will write it with one heading.");
  await expect(page.getByTestId("status-text")).toContainText("Free this session ($0.00)");
  await expect(page.getByTestId("status-text")).not.toContainText("Cost unknown");
  // What went back to the provider never carried the reasoning as words.
  const sent = fake.requests.filter((r) => r.method === "POST").map((r) => r.body);
  expect(sent.at(-1)).not.toContain("The person wants a notes file");
  await shoot(app, page, "02-thinking-and-free-cost", thinking);
});
