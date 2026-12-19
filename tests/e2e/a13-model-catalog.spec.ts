import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { HostedModel } from "@cairn/protocol";
import { FakeProvider } from "@cairn/providers/fake";
import { closeApp, launch, type Launched } from "./app.js";
import { addFakeAccount } from "./live.js";
import { catchUpForkBrowser, UpForkFake } from "./upfork-fake.js";

const upfork = new UpForkFake();
const provider = new FakeProvider({ script: {} });
let current: Launched | undefined;
const hosted: HostedModel = { id: "fixture/hosted", provider: "Fixture Labs", label: "Hosted model", description: "Subscription model metadata from the synthetic catalog.", tier: "standard", capabilities: ["text", "tools", "vision", "streaming"], contextWindow: 128000, maxOutput: 16000, tags: ["coding"], icon: "/email/mark.png", supportsCache: true, modelVersion: 2 };

test.beforeAll(async () => {
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7312";
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/api/cairn/v1/config";
  await upfork.start(7312);
  await provider.start(7313);
});

test.afterAll(async () => {
  if (current) {
    await closeApp(current.app);
    rmSync(current.dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
  await upfork.stop();
  await provider.stop();
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7310";
});

test("the installed picker refreshes subscription previews, refuses tampering and retains BYOK", async () => {
  test.setTimeout(240_000);
  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page, provider);
  await catchUpForkBrowser(app);
  await page.getByTestId("upfork-signin").first().click();
  await expect(page.getByTestId("upfork-signin-dialog")).toBeVisible();
  let authorize: string | undefined;
  await expect.poll(async () => (authorize = await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.at(-1)))).toMatch(/\/oauth\/authorize\?/);
  expect((await fetch(upfork.consent(authorize!))).status).toBe(200);
  await expect(page.getByTestId("upfork-signin-dialog")).toBeHidden();
  await expect(page.getByTestId("sidebar-account")).toHaveAccessibleName("Account settings");
  const sharing = page.getByTestId("sharing-question");
  await expect(sharing).toBeVisible();
  await sharing.getByTestId("sharing-choice-off").click();
  await sharing.getByTestId("sharing-save").click();
  await expect(sharing).toBeHidden();
  await expect(page.getByRole("button", { name: "Dismiss", exact: true })).toHaveCount(0, { timeout: 15_000 });
  const picker = page.getByTestId("model-picker");
  upfork.hostedModels = [];
  await picker.click();
  await expect(page.getByRole("status").filter({ hasText: "no eligible subscription models" })).toBeVisible();
  await page.keyboard.press("Escape");
  upfork.hostedModels = [hosted, { ...hosted, id: "fixture/second", label: "Hosted Vision", tier: "strong", icon: null }];
  await picker.click();
  const row = page.getByTestId("hosted-model-fixture/hosted");
  await expect(row).toBeVisible();
  await expect(page.getByTestId("hosted-model-fixture/second")).toBeVisible();
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("model-option-fake-model")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Model" })).toContainText("UpFork subscription");
  await expect(page.getByRole("dialog", { name: "Model" })).toContainText("Your API keys");
  const tampered = await page.evaluate(() => window.cairn.sessions.op({ op: "prompt.refine", original: "Request should never be sent", model: { accountId: "upfork", modelKey: "fixture/hosted" } }));
  expect(tampered.ok).toBe(false);
  if (!tampered.ok) expect(tampered.error).toContain("execution is not available");
  const star = page.getByTestId("model-option-fake-model").getByRole("button", { name: /Add .* to favourites/ });
  await star.click();
  await expect(page.getByTestId("model-option-fake-model").getByRole("button", { name: /Remove .* from favourites/ })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "UpFork subscription", exact: true }).click();
  await expect(page.getByTestId("model-option-fake-model")).toHaveCount(0);
  await page.getByRole("button", { name: "All models" }).click();
  await page.getByRole("combobox", { name: "Search models" }).fill("Hosted model");
  await page.getByRole("combobox", { name: "Search models" }).press("Enter");
  await expect(picker).not.toContainText("Hosted model");
  await page.getByRole("combobox", { name: "Search models" }).fill("");
  await page.getByRole("button", { name: "Free", exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "All models" }).click();
  const bounds = await page.getByRole("dialog", { name: "Model" }).boundingBox();
  const viewport = await page.evaluate(() => document.documentElement.clientWidth);
  expect(bounds && bounds.width >= 500 && bounds.x >= 0 && bounds.x + bounds.width <= viewport).toBe(true);
  mkdirSync("artifacts/a13", { recursive: true });
  let lightPng = "";
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(t => window.cairn.setTheme(t), theme);
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForTimeout(450);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith("app://cairn/index.html"))!.webContents.capturePage()).toPNG().toString("base64"));
    if (theme === "light") lightPng = png;
    else expect(png).not.toBe(lightPng);
    writeFileSync(`artifacts/a13/${theme}-model-picker.png`, Buffer.from(png, "base64"));
  }
  await page.keyboard.press("Escape");
  upfork.blocked = true;
  await picker.click();
  await expect(page.getByRole("status").filter({ hasText: "UpFork is offline" })).toBeVisible({ timeout: 30_000 });
  await expect(row).toBeVisible(); // Recent preview remains displayable, still disabled.
  await expect(row).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");
  upfork.blocked = false;
  upfork.hostedModels = [];
  await picker.click();
  await expect(page.getByRole("status").filter({ hasText: "no eligible subscription models" })).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("model-option-fake-model")).toBeVisible();
  await page.getByTestId("model-option-fake-model").click();
  await expect(picker).toContainText("fake-model");
  upfork.hostedModels = [hosted];
  upfork.hostedCatalogSchema = 2;
  await picker.click();
  await expect(page.getByRole("status").filter({ hasText: "does not support" })).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("model-option-fake-model")).toBeVisible();
  expect(upfork.log.filter(r => r.path === "/api/cairn/v1/models").every(r => r.bearer && r.method === "GET")).toBe(true);
  await page.keyboard.press("Escape");
  await page.getByTestId("sidebar-account").click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByTestId("sidebar-account")).toHaveAccessibleName("UpFork account (signed out)");
  await picker.click();
  await expect(page.getByRole("status").filter({ hasText: "Sign in to UpFork to see models" })).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId("model-option-fake-model")).toBeVisible();
  await page.keyboard.press("Escape");
});
