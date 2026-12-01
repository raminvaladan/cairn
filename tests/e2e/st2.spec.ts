import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { answerFolderDialog, calls, FAKE_KEY, revealInTranscript, say } from "./live.js";

const first = { id: "deepseek/deepseek-v4.1-flash:free", displayName: "DeepSeek Flash", listing: { pricing: { prompt: "0", completion: "0" } } };
const second = { ...first, id: "z-ai/glm-5.3:free", displayName: "GLM 5.3" };
const third = { ...first, id: "moonshotai/kimi-k3.1-pro:free", displayName: "Kimi K3.1 Pro" };
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let project: string | undefined;

test.beforeAll(() => fake.start(7313));
test.afterAll(() => fake.stop());
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  if (project) rmSync(project, { recursive: true, force: true });
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

async function capture(app: CairnApp, page: Page, label: string): Promise<void> {
  const out = "artifacts/st2";
  mkdirSync(out, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, theme);
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe(theme);
    await page.screenshot({ path: join(out, `${theme}-${label}.png`), animations: "disabled" });
  }
}

test("ST2 settings, model withdrawal, contract estimate and a one-click timing decision and explicit model choice", async () => {
  project = mkdtempSync(join(tmpdir(), "cairn-st2-"));
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "st2-checks", private: true, scripts: { test: "node --test" } }));
  writeFileSync(join(project, "latency.test.cjs"), "require('node:test')('latency example', () => {});");
  current = await launch();
  const { app, page } = current;
  fake.load({ dialect: "router", acceptKeys: [FAKE_KEY], models: [first, second, third] });
  await page.evaluate(async ({ url, key, ids }) => {
    const added = await window.cairn.providers.add({ provider: "custom", format: "openai", label: "Sample router", baseUrl: url, apiKey: key });
    if (!added.ok || !added.outcome.ok) throw new Error("Could not add the sample provider");
    const set = await window.cairn.providers.setModels(added.outcome.account.id, ids);
    if (!set.ok) throw new Error(set.error);
    window.dispatchEvent(new Event("focus"));
  }, { url: fake.baseUrl, key: FAKE_KEY, ids: [first.id, second.id, third.id] });

  await page.keyboard.press("Control+Comma");
  const settings = page.getByTestId("settings-dialog");
  await expect(settings).toBeVisible();
  await settings.getByTestId("settings-search").fill("replace withdrawn");
  await expect(settings.getByTestId("setting-auto-replace-model")).toHaveAttribute("aria-checked", "true");
  await settings.getByTestId("settings-search").fill("separate checker model");
  const checker = settings.getByTestId("setting-checker-model");
  await checker.click();
  const kimi = page.getByTestId(`model-option-${third.id}`);
  await expect(kimi).toContainText("Strong · Slow");
  await kimi.click();
  await expect(checker).toContainText("Kimi K3.1 Pro");
  await capture(app, page, "checker");
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  await answerFolderDialog(app, project);
  await page.getByTestId("empty-action").click();
  await page.getByTestId("checks-confirm").click();
  await expect(page.getByTestId("checks-card")).toBeHidden();
  await expect(page.getByTestId("auto-chip")).toContainText(first.displayName);
  if (await page.getByTestId("learning-toggle").getAttribute("aria-pressed") === "true") await page.getByTestId("learning-toggle").click();

  fake.load({
    dialect: "router", acceptKeys: [FAKE_KEY], models: [second],
    turns: [
      { reply: { kind: "error", error: "provider_unavailable" } },
      calls({ name: "criteria", args: {
        criteria: [{ text: "The project tests pass", check: "test" }],
        estimate: { size: "large", reason: "This affects latency across the app." },
        timingSuggestions: [{ kind: "test", reason: "The test measures latency." }],
      } }),
      say("Reviewed the project's criteria."),
      say("The criteria cover the project tests."),
    ],
  });
  await page.locator("#composer").fill("Review the app's latency.");
  await page.getByTestId("send-button").click();
  const contract = page.getByTestId("contract").last();
  await expect(contract).toHaveAttribute("data-waiting", "true");
  await expect(contract.getByTestId("contract-estimate")).toContainText("Large. This affects latency");
  await expect(page.getByTestId("auto-chip")).toContainText(second.displayName);
  const suggestion = page.getByTestId("timing-suggestion-test");
  await expect(suggestion).toContainText("The test measures latency");
  const fallback = page.getByTestId("fallback-choose-model");
  await revealInTranscript(page, fallback);
  await expect(fallback).toBeVisible();
  await capture(app, page, "fallback-and-estimate");
  await suggestion.getByRole("button", { name: "Mark timing-sensitive", exact: true }).click();
  await expect(suggestion).toBeHidden();
  await contract.getByTestId("contract-start").click();
  await expect(page.getByText("Reviewed the project's criteria.", { exact: true })).toBeVisible();
  await expect(page.getByTestId("stop-button")).toBeHidden();
  await page.locator("#composer").fill("Summarize the criteria.");
  await page.getByTestId("send-button").click();
  await expect(page.getByText("The criteria cover the project tests.", { exact: true })).toBeVisible();
  expect(fake.requests.filter((r) => r.method === "POST").map((r) => (JSON.parse(r.body) as { model: string }).model)).toEqual([first.id, second.id, second.id, second.id]);

  // Pin the same model Auto already picked, then simulate the reported GLM-to-DeepSeek sequence.
  await expect(page.getByTestId("stop-button")).toBeHidden();
  await page.getByTestId("model-picker").click();
  await page.getByTestId(`model-option-${second.id}`).click();
  await expect(page.getByTestId("auto-chip")).toBeHidden();
  await expect(page.getByTestId("model-picker")).toContainText(second.displayName);
  fake.load({
    dialect: "router", acceptKeys: [FAKE_KEY], models: [first],
    turns: [{ reply: { kind: "error", error: "provider_unavailable" } }, say("Hello on the model you chose.")],
  });
  await page.locator("#composer").fill("Hello.");
  await page.getByTestId("send-button").click();
  const replacement = page.getByTestId("ask-card").filter({ hasText: "Choose a replacement model" });
  await expect(replacement).toContainText("its current list omits that model");
  const sentModels = () => fake.requests.filter((r) => r.method === "POST").map((r) => (JSON.parse(r.body) as { model: string }).model);
  expect(sentModels()).toEqual([second.id]);
  await expect(page.getByTestId("model-picker")).toContainText(second.displayName);
  await replacement.getByTestId("ask-option").filter({ hasText: first.displayName }).click();
  await expect(page.getByText("Hello on the model you chose.", { exact: true })).toBeVisible();
  expect(sentModels()).toEqual([second.id, first.id]);
});
