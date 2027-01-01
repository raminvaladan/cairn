/**
 * P14 — orchestration in the packaged app, every model reply from the scripted fake (7313). No real provider or key:
 * the fake is added as an OpenAI-format account whose two listed model ids are in Cairn's bundled catalog, so the
 * passports (tier and price) are the catalog's: the dearer one leads, the cheaper one works.
 *
 *  1. The three-way offer with its forecasts, before any work. "Use the orchestra" (the person's "continue") gives the standing
 *     permission (D-P14-01), shown above the composer: three workers start in a row with no question, one of them
 *     lies about success and is caught by its checks; the person takes the permission back and the next worker asks.
 *  2. Parent and children in the timeline and the sidebar; a worker's own session with its line back to the leader.
 *  3. The result: the forecast beside the real cost, split by model.
 *  4. D (P13's flaky send): a message typed before the folder dialog answers is kept, and the send button works.
 * Screenshots of every new surface in both themes under artifacts/p14/.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FakeProvider, type FakeScriptInput } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { FAKE_KEY, answerFolderDialog, calls, say } from "./live.js";
import { recordMetric } from "./metrics.js";
import { MiB, cairnProcesses } from "./proc.js";
import { INSTALLED_EXE } from "./paths.js";

type Turn = NonNullable<FakeScriptInput["turns"]>[number];
const OUT = "artifacts/p14";
const LEAD = "gpt-6-astra";
const WORK = "gpt-6.1-sol";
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

const load = (turns: Turn[]) => fake.load({ acceptKeys: [FAKE_KEY], models: [{ id: LEAD }, { id: WORK }], turns });

async function addAccount(page: Page, models = [LEAD, WORK]): Promise<void> {
  fake.load({ acceptKeys: [FAKE_KEY], models: models.map(id => ({ id })), turns: [] });
  const id = await page.evaluate(
    async (a) => {
      const r = await window.cairn.providers.add({ provider: "openai", format: "openai", label: "Fake provider", baseUrl: a.url, apiKey: a.key });
      if (!r.ok || !r.outcome.ok) throw new Error(JSON.stringify(r));
      const set = await window.cairn.providers.setModels(r.outcome.account.id, a.models);
      if (!set.ok) throw new Error(set.error);
      return r.outcome.account.id;
    },
    { url: fake.baseUrl, key: FAKE_KEY, models },
  );
  expect(id).toBeTruthy();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

async function setTheme(app: CairnApp, page: Page, theme: "light" | "dark"): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
}

/** The window in both themes, captured by Electron with transitions off (LESSONS P11.2–3); `at` is scrolled into view first. */
async function shoot(app: CairnApp, page: Page, name: string, at?: Locator): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.evaluate(() => {
    const s = document.createElement("style");
    s.id = "p14-no-transitions";
    s.textContent = "*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}";
    document.head.append(s);
  });
  if (at) await at.scrollIntoViewIfNeeded();
  // A window covered by other windows stops producing frames, and a capture then mixes new tiles with stale ones (in one
  // run the dark shots kept light rows). Without background throttling the covered window keeps rendering (LESSONS P14.4).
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
  await page.evaluate(() => document.getElementById("p14-no-transitions")?.remove());
}

async function throttling(app: CairnApp, on: boolean): Promise<void> {
  await app.evaluate((electron, value) => {
    type Win = { webContents: { getURL(): string; setBackgroundThrottling(on: boolean): void; invalidate(): void } };
    const win = (electron as unknown as { BrowserWindow: { getAllWindows(): Win[] } }).BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
    win?.webContents.setBackgroundThrottling(value);
    if (!value) win?.webContents.invalidate();
  }, on);
}

/** A new session in `folder`, waiting until the composer is bound to it (the real condition, not a guess: D). */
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

const PARTS = {
  price: { title: "Add formatPrice", file: "src/price.js", code: (bug = false) => `exports.formatPrice = (n) => "$" + ${bug ? "n" : "n.toFixed(2)"};\n`, testFile: "test/price.test.js", test: 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { formatPrice } = require("../src/price.js");\ntest("formats a price", () => assert.equal(formatPrice(3), "$3.00"));\n' },
  tax: { title: "Add addTax", file: "src/tax.js", code: (bug = false) => `exports.addTax = (n) => ${bug ? "n + 10" : "Math.round(n * 110) / 100"};\n`, testFile: "test/tax.test.js", test: 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { addTax } = require("../src/tax.js");\ntest("adds ten per cent", () => assert.equal(addTax(20), 22));\n' },
  label: { title: "Add makeLabel", file: "src/label.js", code: () => 'exports.makeLabel = (name, price) => name + ": " + price;\n', testFile: "test/label.test.js", test: 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { makeLabel } = require("../src/label.js");\ntest("joins a name and a price", () => assert.equal(makeLabel("Tea", "$3.00"), "Tea: $3.00"));\n' },
};
type Part = keyof typeof PARTS;
const brief = (k: Part) => `Create ${PARTS[k].file} exporting the helper, and ${PARTS[k].testFile} testing it. Done when npm run test passes.`;
const doPart = (k: Part, bug = false) =>
  calls({ name: "write_file", args: { path: PARTS[k].file, content: PARTS[k].code(bug) } }, { name: "write_file", args: { path: PARTS[k].testFile, content: PARTS[k].test } });
const spawn = (k: Part, b = brief(k)): Turn => calls({ name: "spawn_worker", args: { title: PARTS[k].title, brief: b } });

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-p14-shop-"));
  temp.push(dir);
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "test"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "shop", private: true, scripts: { test: "node --test" } }, null, 2));
  writeFileSync(join(dir, "test", "base.test.js"), 'const test = require("node:test");\ntest("the project runs", () => {});\n');
  return dir;
}

test("An unknown model offers all queue timings and handles a stop at a session permission", async () => {
  const shop = project();
  current = await launch();
  const { app, page } = current;
  const model = "glm5.3";
  const worker = "deepseekv4.1-flash-1017";
  await addAccount(page, [model, worker]);
  await newSessionIn(app, page, shop);
  await page.getByTestId("checks-card").getByTestId("checks-confirm").click();
  await page.getByTestId("model-picker").click();
  await page.getByTestId("model-option-" + model).click();
  const script = (turns: Turn[]) => fake.load({ acceptKeys: [FAKE_KEY], models: [{ id: model }, { id: worker }], turns });
  // Background title and classification requests have no session tools.
  const requests = () => fake.requests.filter(r => r.path.endsWith("/chat/completions")).map(r => JSON.parse(r.body)).filter(r => r.tools?.length);
  const choice = page.getByTestId("queue-when-choice");
  const queue = async (text: string, label: string) => {
    await choice.getByRole("radio", { name: label }).click();
    await page.locator("#composer").fill(text);
    await page.getByTestId("queue-button").click();
  };
  const done = page.getByTestId("session-status");
  script(Array.from({ length: 6 }, () => say("Ready.")));
  await send(page, "Hello");
  await expect(page.getByText("Ready.").first()).toBeVisible({ timeout: 60_000 });
  await expect(done).toHaveAttribute("data-state", "done");
  script([
    calls({ name: "start_session", args: { title: "Review", model: worker, message: "Review the design." } }),
    say("Understood the change."), say("Handled the next task."),
  ]);
  await send(page, "در یک سشن تازه با مدل deepseekv4.1-flash-1017 طرح را بررسی کن");
  const permission = page.getByTestId("permission-question");
  await expect(permission).toBeVisible({ timeout: 60_000 });
  await expect(permission).toContainText(worker);
  expect(requests()[0].model).toBe(model);
  expect(JSON.stringify(requests()[0].tools)).toContain("start_session");
  await expect(choice.getByRole("radio")).toHaveCount(3);
  await queue("Next task only.", "After this task");
  await queue("Update the current task.", "Tell it now");
  await expect(page.getByTestId("queue-item")).toHaveCount(2);
  await expect(permission).toBeVisible();
  await queue("Cancel the session request.", "Stop and read this");
  await expect(permission).toHaveCount(0);
  await expect(page.getByText("Handled the next task.").first()).toBeVisible({ timeout: 60_000 });
  await expect(done).toHaveAttribute("data-state", "done");
  await expect(page.getByTestId("queue-item")).toHaveCount(0);
  await expect(page.getByTestId("session-row")).toHaveCount(1);
  const wire = requests();
  expect(JSON.stringify(wire[1].messages)).toContain("Update the current task.");
  expect(JSON.stringify(wire[1].messages)).toContain("Cancel the session request.");
  expect(JSON.stringify(wire[1].messages)).not.toContain("Next task only.");
  expect(JSON.stringify(wire[2].messages)).toContain("Next task only.");
  expect(wire.every(r => r.model === model)).toBe(true);
});

test("A Persian session test opens an independent visible session and reports its reply", async () => {
  const shop = project();
  current = await launch();
  const { app, page } = current;
  await addAccount(page);
  await newSessionIn(app, page, shop);
  await page.getByTestId("checks-card").getByTestId("checks-confirm").click();
  await page.getByTestId("model-picker").click();
  await page.getByTestId(`model-option-${LEAD}`).click();
  // Title generation and idle classification can also use the fake. Check the target's own log below.
  load(Array.from({ length: 6 }, () => say("سلام رامین")));
  await send(page, "سلام");
  await expect(page.getByText("سلام رامین").first()).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => {
    const list = await page.evaluate(() => window.cairn.sessions.op({ op: "list" }));
    return list.ok && list.result.op === "list" && list.result.sessions[0]?.state;
  }).toBe("done");
  load([calls({ name: "start_session", args: { title: "Test", message: "پیام آزمایشی", complexity: "simple" } }), ...Array.from({ length: 6 }, () => say("پیام دریافت شد"))]);
  const start = performance.now();
  await send(page, "عزیزم لطفا برام یه سشن جدید باز کن و بهش یه پیام تست بده و نتیجه رو بگو");
  const permission = page.getByTestId("permission-question");
  await expect(permission).toBeVisible({ timeout: 60000 });
  const wire = fake.requests.filter((r) => r.path.endsWith("/chat/completions")).map((r) => JSON.parse(r.body)).find((r) => r.tools?.some((t: { function: { name: string } }) => t.function.name === "start_session"));
  expect(wire.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(expect.arrayContaining(["start_session", "send_session_message", "session_progress", "split_task", "spawn_worker"]));
  console.log("Permission shown (ms)", performance.now() - start);
  const approved = performance.now();
  await permission.getByTestId("permission-allow").click();
  await expect.poll(async () => {
    const result = await page.evaluate(() => window.cairn.sessions.op({ op: "list" }));
    if (!result.ok || result.result.op !== "list") return 0;
    return result.result.sessions.filter((s) => !s.parentSessionId).length;
  }, { timeout: 60_000 }).toBe(2);
  console.log("Visible session (ms)", performance.now() - start);
  console.log("From approval to visible session (ms)", performance.now() - approved);
  await expect(page.getByText("پیام دریافت شد").first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("[data-testid=session-row]:not([data-worker])")).toHaveCount(2);
  const supervisor = await page.getByTestId("session").getAttribute("data-session");
  await expect.poll(() => page.evaluate(async (supervisorId) => {
    const list = await window.cairn.sessions.op({ op: "list" });
    if (!list.ok || list.result.op !== "list") return "list failed";
    const target = list.result.sessions.find((s) => s.id !== supervisorId);
    if (!target) return "missing session";
    const history = await window.cairn.sessions.op({ op: "read", sessionId: target.id });
    if (!history.ok || history.result.op !== "read") return "read failed";
    const recorded = history.result.events.some((e) => e.type === "session.created" && JSON.stringify(e.payload).includes(supervisorId!));
    const responded = history.result.events.some((e) => e.type === "message.model.completed" && JSON.stringify(e.payload).includes("پیام دریافت شد"));
    return { recorded, responded, types: history.result.events.map((e) => e.type) };
  }, supervisor)).toMatchObject({ recorded: true, responded: true });
  console.log("Reply (ms)", performance.now() - start);
});

test("P14: a saved orchestra choice remains actionable after the core restarts", async () => {
  const shop = project();
  current = await launch();
  const { app, page } = current;
  await addAccount(page);
  await newSessionIn(app, page, shop);
  const checks = page.getByTestId("checks-card");
  await expect(checks).toContainText("npm run test");
  await checks.getByTestId("checks-confirm").click();
  await page.getByTestId("model-picker").click();
  await page.getByTestId(`model-option-${LEAD}`).click();
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-accept_edits").click();
  load([calls({ name: "split_task", args: { parts: (["price", "tax"] as Part[]).map((part) => ({ title: PARTS[part].title, brief: brief(part) })), reason: "Independent parts." } })]);
  await send(page, "Delegate adding the shop price and tax helpers to workers.");
  const choose = page.getByTestId("orchestra-choose-orchestra");
  await expect(choose).toBeEnabled({ timeout: 60_000 });
  const before = await page.evaluate(() => window.cairn.ping());
  if (!before.ok) throw new Error("The core was not ready before the simulated restart.");
  execFileSync("taskkill", ["/PID", String(before.core.pid), "/F"], { stdio: "ignore" });
  await expect.poll(async () => {
    const ping = await page.evaluate(() => window.cairn.ping());
    return ping.ok && ping.core.pid !== before.core.pid;
  }, { timeout: 30_000 }).toBe(true);
  await expect(choose).toBeEnabled();
  load([spawn("price"), doPart("price"), say("Price helper complete."), say("The worker added the helper.")]);
  await choose.click();
  await expect(page.getByTestId("orchestra-offer")).toHaveAttribute("data-chosen", "orchestra");
  await expect(page.getByTestId("worker-step")).toHaveAttribute("data-child", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 60_000 });
});

test("P14: the three-way offer, the standing permission and its revoke, workers judged by their checks (one lying), parent and children, the forecast against the real cost", async () => {
  test.setTimeout(900_000);
  const shop = project();
  current = await launch();
  const { app, page } = current;
  await page.waitForTimeout(60_000);
  const memIdle = MiB(cairnProcesses(INSTALLED_EXE).reduce((n, p) => n + p.privateBytes, 0));
  await addAccount(page);
  // The setting, as the composer shows it: Always ask is the default.
  await newSessionIn(app, page, shop);
  const checks = page.getByTestId("checks-card");
  await expect(checks).toContainText("npm run test");
  await checks.getByTestId("checks-confirm").click();
  await expect(checks).toBeHidden();
  await page.getByTestId("model-picker").click();
  await page.getByTestId(`model-option-${LEAD}`).click();
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-accept_edits").click();
  await page.getByTestId("orchestra-setting").click();
  await expect(page.getByTestId("orchestra-setting-ask")).toBeVisible();
  await shoot(app, page, "01-orchestra-setting");
  await page.keyboard.press("Escape");

  load([
    calls({ name: "split_task", args: { parts: (["price", "tax", "label"] as Part[]).map((k) => ({ title: PARTS[k].title, brief: brief(k), files: [PARTS[k].file] })), reason: "Three independent helpers, each with its own test." } }),
    say("I split the task into three parts; choose how to do it."), // not reached: the offer waits
  ]);
  // The fake answers in order: the offer's turn ends at the question, then everything after "continue".
  await send(page, "Add three shop helpers, each with a test: formatPrice, addTax and makeLabel.");
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
  const offer = page.getByTestId("orchestra-offer");
  await expect(offer).toBeVisible({ timeout: 60_000 });
  await expect(offer.getByTestId("orchestra-option")).toHaveCount(3);
  await expect(offer.getByTestId("orchestra-parts").locator("li")).toHaveCount(3);
  await expect(offer).toContainText("An estimate, not a quote");
  for (const c of ["alone", "cheap", "orchestra"]) await expect(offer.locator(`[data-choice=${c}]`).getByTestId("orchestra-cost")).toHaveText(/^≈ \$\d/);
  await shoot(app, page, "02-three-way-offer", offer);

  // "Use the orchestra": the standing permission; three workers in a row, the second one lying.
  load([
    spawn("price"),
    doPart("price"), say("formatPrice is in, with its test."), // worker 1
    spawn("tax"),
    doPart("tax", true), say("All tests pass. addTax is done."), // worker 2: wrong, and says it passed
    say("Fixed. Everything passes now."), // told its checks failed, it changes nothing and claims success again
    spawn("tax", `${brief("tax")} Ten per cent: addTax(20) must be 22, so multiply by 1.1 and round to cents.`),
    doPart("tax"), say("addTax multiplies by 1.1 now."), // worker 3 (the same part, a better brief)
    { ...spawn("label"), delivery: { headersDelayMs: 20_000 } }, // the person takes the permission back while this waits
  ]);
  await offer.getByTestId("orchestra-choose-orchestra").click();
  const banner = page.getByTestId("standing-permission");
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText("does not change the mode, lift a guard, skip a question in a worker, or open the architecture gate");
  const workers = page.getByTestId("worker-step");
  await expect(workers).toHaveCount(3, { timeout: 180_000 });
  await expect(workers.nth(2)).toHaveAttribute("data-verified", "true", { timeout: 180_000 });
  await expect(page.getByTestId("permission-question")).toHaveCount(0);
  await shoot(app, page, "03-standing-permission-in-force", banner);

  // The person takes it back while the leader's next step is on its way; the next start asks.
  await banner.getByTestId("standing-revoke").click();
  await expect(banner).toHaveCount(0);
  // The lying worker, caught by its checks.
  await expect(workers.nth(1)).toHaveAttribute("data-verified", "false");
  await expect(workers.nth(1).getByTestId("worker-lied")).toContainText("The checks say otherwise");
  await expect(workers.nth(1).getByTestId("worker-checks")).toContainText("failed");
  await expect(page.locator("[data-row=notice][data-notice=orchestra]").last()).toContainText("You took the standing permission back");
  const ask = page.getByTestId("permission-question");
  await expect(ask).toBeVisible({ timeout: 60_000 });
  await expect(ask).toContainText('Start a worker for "Add makeLabel"');
  await shoot(app, page, "05-standing-revoked-next-asks", ask);
  await shoot(app, page, "04-lying-worker-caught", workers.nth(1));
  await ask.scrollIntoViewIfNeeded();
  load([doPart("label"), say("makeLabel is in."), say("All three helpers are in; the checks decide.")]);
  await ask.getByRole("button", { name: "Allow once" }).click();
  await expect(workers).toHaveCount(4, { timeout: 120_000 });

  // The leader's own checks over the whole result, its card, and the forecast beside the real cost.
  const card = page.getByTestId("proof-card").last();
  await expect(card).toHaveAttribute("data-verdict", "done", { timeout: 180_000 });
  const result = page.getByTestId("orchestra-result");
  await expect(result).toBeVisible();
  await expect(result.getByTestId("orchestra-forecast")).toHaveText(/^\$\d/);
  await expect(result.getByTestId("orchestra-actual")).toHaveText(/^\$\d/);
  await expect(result.getByTestId("cost-model")).toHaveCount(2);
  const forecast = await result.getByTestId("orchestra-forecast").textContent();
  const actual = await result.getByTestId("orchestra-actual").textContent();
  const diff = await result.getByTestId("orchestra-diff").textContent();
  await shoot(app, page, "06-result-forecast-and-cost-by-model", result);
  for (const k of ["price", "tax", "label"] as Part[]) expect(readFileSync(join(shop, PARTS[k].file), "utf8")).toBe(PARTS[k].code());

  // Parent and children: the sidebar nests the workers under the leader; a worker's own session leads back.
  const leaderId = await page.getByTestId("session").getAttribute("data-session");
  await expect(page.locator("[data-testid=session-row][data-worker]")).toHaveCount(4);
  const workerCardTrigger = page.getByRole("button", { name: "4 worker sessions" });
  await expect(workerCardTrigger).toBeVisible();
  await workerCardTrigger.click();
  await expect(page.getByRole("region", { name: "Worker sessions" }).getByRole("button")).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(workerCardTrigger).toBeFocused();
  await shoot(app, page, "07-parent-and-children-timeline", workers.first());
  await workers.nth(1).getByTestId("worker-open").click();
  await expect(page.getByTestId("parent-line")).toBeVisible();
  await expect(page.getByTestId("proof-card").last()).toHaveAttribute("data-verdict", "failed");
  await shoot(app, page, "08-worker-session", page.getByTestId("proof-card").last());
  await page.getByTestId("parent-open").click();
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", leaderId!);

  const memSession = MiB(cairnProcesses(INSTALLED_EXE).reduce((n, p) => n + p.privateBytes, 0));
  recordMetric("p14", { forecast, actual, diff, memIdle, memAfterOrchestra: memSession });
  console.log(`[p14] forecast ${forecast} actual ${actual} (${diff}); memory idle ${memIdle} MiB, after the orchestrated task ${memSession} MiB`);
});

test("D: a message typed before the folder dialog answers is kept, and the send button works", async () => {
  test.setTimeout(240_000);
  const shop = project();
  current = await launch();
  const { app, page } = current;
  await addAccount(page);
  // The dialog answers late, as on a busy laptop: the message is typed first.
  await app.evaluate((electron, dir) => {
    const dialog = (electron as unknown as { dialog: { showOpenDialog: unknown } }).dialog;
    dialog.showOpenDialog = () => new Promise((r) => setTimeout(() => r({ canceled: false, filePaths: [dir] }), 1_500));
  }, shop);
  await page.keyboard.press("Control+N");
  await page.getByTestId("empty-action").click();
  const text = "Say hello in one line.";
  await page.locator("#composer").fill(text);
  await expect(page.locator("#composer"), "the composer did not bind to the folder").not.toHaveAttribute("placeholder", /Open a folder first/, { timeout: 15_000 });
  await expect(page.locator("#composer"), "the message typed before the folder was chosen was lost").toHaveValue(text);
  load([say("Hello.")]);
  await expect(page.getByTestId("send-button")).toBeEnabled({ timeout: 10_000 });
  await page.getByTestId("send-button").click();
  await expect(page.locator("[data-row]").first()).toBeVisible({ timeout: 30_000 });
});
