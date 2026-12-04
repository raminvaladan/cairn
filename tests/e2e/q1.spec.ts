/**
 * Q1 on the packaged app (Ramin's policy items 32, 26 and 28), through the real window, core and tools, every model
 * reply from the scripted fake on 7313. The fake's models are catalog ids, so their passports are the catalog's: a
 * strong model goes on while a card is open, makes assumption cards and takes a message mid-work.
 *
 * Task 1: the model keeps a task list and asks a card of two questions (one can never be assumed: it publishes) plus
 * one that can be undone (an assumption card). The card's step waits; the work goes on with the README (a command that
 * takes a few seconds), then stops for the card. The person is on the "Waiting for you" page meanwhile; coming back,
 * the three lines say what happened, what is left and what is needed. They answer with a click each and "Remember for
 * this project"; the answer reaches the model between two steps. The proof card lists the assumption.
 * Task 2: a message while the model works: "Tell it now" is read at the next step, the queue says when each is read,
 * and a queued one is edited and moved. Task 3: the same question again is not asked ("as you answered before").
 * Every state is captured light then dark (artifacts/q1/).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { FAKE_KEY, answerFolderDialog, calls, revealInTranscript, say, type Turn } from "./live.js";

const OUT = "artifacts/q1";
const MODEL = "gpt-6.1-sol";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let project: string;

const load = (turns: Turn[]) => fake.load({ acceptKeys: [FAKE_KEY], models: [{ id: MODEL }], turns });
const opt = (label: string, consequence: string) => ({ label, consequence });
const DB = { question: "Which database should the app use?", options: [opt("SQLite", "One file next to the app, nothing to install."), opt("Postgres", "A server to run, ready for many users.")], recommended: "SQLite", reason: "Nothing to install, and the app has one user for now.", reversible: false };
const DOCS = { question: "Should the README list the steps to publish a release?", options: [opt("Yes", "The README gets a short release section."), opt("No", "Releases stay out of the README.")], recommended: "No", reason: "Releasing is not set up yet.", reversible: true };
const PORT = { question: "Which port should the dev server use?", options: [opt("3000", "The usual port for this kind of app."), opt("8080", "Free if 3000 is taken.")], recommended: "3000", reason: "Nothing else here uses it.", reversible: true };
/** A command that takes a few seconds, so the window can be seen while the work goes on. */
const SLOW = "node -e \"setTimeout(() => console.log('README checked'), 15000)\"";
const SLOWER = "node -e \"setTimeout(() => console.log('footer checked'), 12000)\"";

function makeSample(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-q1-"));
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "notes", private: true, scripts: { test: "node --test" } }, null, 2));
  writeFileSync(join(dir, "test", "app.test.js"), 'const test = require("node:test");\nconst assert = require("node:assert");\n\ntest("the app starts", () => assert.equal(1, 1));\n');
  return dir;
}

test.beforeAll(async () => {
  await fake.start(7313);
});
test.afterAll(async () => {
  await fake.stop();
});
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  rmSync(project, { recursive: true, force: true });
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

async function setTheme(app: CairnApp, page: Page, theme: "light" | "dark"): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
}

async function settle(page: Page, ms = 450): Promise<void> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(ms);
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

/** Puts a row at the top of the transcript by scrolling the transcript itself. */
async function toTop(page: Page, row: ReturnType<Page["locator"]>): Promise<void> {
  await revealInTranscript(page, row);
  const handle = await row.first().elementHandle();
  await page.getByTestId("transcript").evaluate((t, el) => {
    if (el) t.scrollTop += (el as Element).getBoundingClientRect().top - t.getBoundingClientRect().top - 8;
    document.scrollingElement?.scrollTo(0, 0);
  }, handle);
}

/** The window in front and focused, as a person looking at it (the away summary reads focus). */
async function focusWindow(app: CairnApp, page: Page): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
    const w = win as unknown as { show(): void; focus(): void; webContents: { focus(): void } } | undefined;
    w?.show();
    w?.focus();
    w?.webContents.focus();
  });
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
}

test("Q1 in the packaged app: a card that does not stop the work, an assumption, coming back, a message mid-work, a remembered answer", async () => {
  test.setTimeout(420_000);
  project = makeSample();
  current = await launch();
  const { app, page } = current;
  const both = async (name: string, ms = 450) => {
    for (const theme of ["light", "dark"] as const) {
      await setTheme(app, page, theme);
      await settle(page, ms);
      await capture(app, `${theme}-${name}.png`);
    }
  };
  // The fake as an OpenAI-format account whose model id is in the catalog: a strong model's passport.
  load([]);
  await page.evaluate(
    async (a) => {
      const r = await window.cairn.providers.add({ provider: "openai", format: "openai", label: "Fake provider", baseUrl: a.url, apiKey: a.key });
      if (!r.ok || !r.outcome.ok) throw new Error(JSON.stringify(r));
      const set = await window.cairn.providers.setModels(r.outcome.account.id, [a.model]);
      if (!set.ok) throw new Error(set.error);
    },
    { url: fake.baseUrl, key: FAKE_KEY, model: MODEL },
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await answerFolderDialog(app, project);
  await page.getByTestId("empty-action").click();
  await expect(page.getByTestId("learning-toggle")).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  await page.getByTestId("learning-toggle").click();
  const checks = page.getByTestId("checks-card");
  await expect(checks).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("checks-confirm").click();
  await expect(checks).toBeHidden();
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-bypass").click();
  await page.getByTestId("bypass-dialog").getByRole("button", { name: "Switch to Bypass" }).click();
  await focusWindow(app, page);

  // ─── Task 1: a card the work goes on without; an assumption; the person away; coming back; one-click answers ───
  load([
    calls({ name: "task_list", args: { items: [{ id: "db", text: "Set up the database", state: "in_progress" }, { id: "readme", text: "Write the README", state: "pending" }] } }),
    calls({ name: "ask_user", args: { title: "Before the setup", questions: [DB, DOCS, PORT], blocks: ["db"] } }),
    calls({ name: "criteria", args: { criteria: [{ text: "The project's tests pass after the change", check: "test" }] } }),
    calls({ name: "write_file", args: { path: "README.md", content: "# Notes\n\nRun `npm start`; the dev server listens on port 3000.\n" } }),
    calls({ name: "run_command", args: { command: SLOW } }),
    say("The README is written. The database waits for your answer."),
    calls({ name: "write_file", args: { path: "db.json", content: '{ "engine": "sqlite", "file": "notes.db" }\n' } }),
    calls({ name: "task_list", args: { items: [{ id: "db", text: "Set up the database", state: "completed" }, { id: "readme", text: "Write the README", state: "completed" }] } }),
    say("Set up SQLite, as you chose; the README has no release section."),
  ]);
  await page.locator("#composer").fill("Set up the notes app: a database, and a README that says how to run it.");
  await page.getByTestId("send-button").click();
  const card = page.getByTestId("ask-card").last();
  await expect(card).toHaveAttribute("data-state", "open-going", { timeout: 60_000 });
  // The card's shape: one active question of two (the port became an assumption), with the recommended option first.
  await expect(card.getByTestId("ask-question")).toHaveCount(1);
  await expect(card.getByTestId("ask-progress")).toContainText("Question 1 of 2");
  await expect(card.getByTestId("ask-option").first()).toHaveAttribute("data-recommended", "yes");
  await expect(card.getByTestId("ask-option").first()).toContainText("SQLite");
  await expect(card.getByTestId("ask-reason").first()).toContainText("Recommended because nothing to install");
  await expect(card.getByTestId("ask-status")).toContainText("The work goes on meanwhile: 1 other step");
  const assumption = page.getByTestId("assumption-card").last();
  await expect(assumption).toContainText("I assumed 3000 because nothing else here uses it.");
  // While the README's command runs: the quiet badge in the sidebar, no notification (no work.waiting yet).
  await expect(page.getByTestId("asking-badge")).toBeVisible({ timeout: 20_000 });
  await card.scrollIntoViewIfNeeded();
  await both("01-card-work-goes-on");
  // The person leaves for the "Waiting for you" page while the work goes on (the README's command still runs).
  await expect(page.getByTestId("ask-card").last()).toHaveAttribute("data-state", "open-going");
  await focusWindow(app, page);
  await page.getByTestId("decisions-button").click();
  const stopped = page.getByTestId("decisions-stopped");
  await expect(stopped.getByTestId("decision-row")).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByTestId("decisions-going").getByTestId("decision-row")).toHaveCount(1);
  await expect(page.getByTestId("decisions-count")).toHaveText("1");
  // How Cairn asks: the default time and the two stricter choices. ST1 (item 30) moved them to Settings; the page says
  // what they are now and opens Settings at them.
  await expect(page.getByTestId("ask-settings-summary")).toContainText("after 30 minutes");
  await both("02-waiting-for-you-page");
  await page.getByTestId("ask-settings-open").click();
  const settings = page.getByTestId("settings-dialog");
  await expect(settings).toBeVisible();
  const minutes = settings.getByTestId("ask-default-minutes");
  await expect(minutes.getByRole("radio")).toHaveText(["5 min", "15 min", "30 min", "1 h", "Never"]);
  await expect(minutes.getByRole("radio", { name: "30 min" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("ask-no-assume")).toHaveAttribute("aria-checked", "false");
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(settings).toHaveCount(0);
  // Back to the session: three lines on what happened, what is left, what is needed.
  await stopped.getByTestId("decision-row").click();
  const away = page.getByTestId("away-card");
  await expect(away).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("away-happened")).toContainText("While you were away:");
  await away.getByTestId("away-expand").click();
  await expect(page.getByTestId("away-left")).toContainText("Left:");
  await expect(page.getByTestId("away-decision")).toContainText("Needs you: an answer to “Before the setup”, and the work waits for it.");
  await expect(card.getByTestId("ask-status")).toContainText("The work has stopped");
  await card.scrollIntoViewIfNeeded();
  await both("03-coming-back");
  await page.getByTestId("away-dismiss").click();
  await expect(away).toBeHidden();
  // The composer presents one question at a time; saved picks persist across steps.
  await expect(page.getByTestId("composer-decisions").getByTestId("ask-card")).toBeVisible();
  await expect(card.getByTestId("ask-progress")).toContainText("Question 1 of 2");
  await card.getByTestId("ask-question").nth(0).getByTestId("ask-option").nth(0).click();
  await card.getByRole("button", { name: "Next" }).click();
  await expect(card.getByTestId("ask-progress")).toContainText("Question 2 of 2");
  await expect(card).toContainText("Always asked, never assumed: it publishes something.");
  await card.getByTestId("ask-question").nth(0).getByTestId("ask-option").nth(0).click();
  await card.getByTestId("ask-remember").click();
  await both("04-card-answered-before-send");
  await card.getByRole("button", { name: "Send answers" }).click();
  await expect(page.getByRole("region", { name: "Questions awaiting answers" })).toHaveCount(0, { timeout: 20_000 });
  const decision = page.locator('[data-row="ask"]').last();
  await revealInTranscript(page, decision);
  await decision.locator("summary").click();
  await expect(card).toHaveAttribute("data-state", "user");
  await expect(card.getByTestId("ask-status")).toContainText("Cairn remembers it for this project");
  const proof = page.getByTestId("proof-card").last();
  await revealInTranscript(page, proof);
  await expect(proof).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await revealInTranscript(page, proof);
  await expect(proof.getByTestId("proof-decision")).toHaveCount(1);
  await expect(proof.getByTestId("proof-decision").first()).toContainText("assumed 3000");
  await toTop(page, proof);
  await both("05-proof-card-decisions");

  // ─── Task 2: a message mid-work ("Tell it now"), the queue with its timing, an edit and a move ───
  load([
    calls({ name: "task_list", args: { items: [{ id: "f", text: "Add a footer", state: "in_progress" }] } }),
    calls({ name: "criteria", args: { criteria: [{ text: "The project tests pass with the footer", check: "test" }] } }),
    calls({ name: "run_command", args: { command: SLOWER } }),
    calls({ name: "task_list", args: { items: [{ id: "f", text: "Add a footer", state: "completed" }] } }),
    say("Added the footer in red, with the old label."),
    say("Done: the footer link goes to the help page."),
  ]);
  await page.locator("#composer").fill("Add a footer to the notes page.");
  await page.getByTestId("send-button").click();
  await expect(page.locator('[data-row="tool"][data-tool="run_command"]').last()).toHaveAttribute("data-state", "running");
  await expect(page.getByTestId("stop-button")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("queue-when-choice")).toBeVisible();
  await page.locator("#composer").fill("Make the footer link go to the help page.");
  await page.keyboard.press("Enter");
  await page.getByTestId("queue-when-choice").getByRole("radio", { name: "Tell it now" }).click();
  await page.locator("#composer").fill("Make the footer red, and keep the old label.");
  await page.keyboard.press("Enter");
  // Both queued while the command runs: the "after" one first, then the "now" one; the person moves and edits them.
  await expect(page.getByTestId("queue-item")).toHaveCount(2);
  await expect(page.getByTestId("queue-item").nth(1)).toHaveAttribute("data-when", "now");
  await expect(page.getByTestId("queue-item").nth(1).getByTestId("queue-when-words")).toHaveText("At the model's next step");
  await expect(page.getByTestId("queue-item").nth(0).getByTestId("queue-when-words")).toHaveText("When this task ends");
  await expect(page.getByTestId("queue-label")).toHaveText(["Next", "Soon"]);
  await both("06-queue-while-working");
  // The "now" message is read at the first safe point (after the command's result): shown as the person's row.
  const midwork = page.locator("[data-row=user][data-midwork=now]");
  await expect(midwork).toHaveCount(1, { timeout: 60_000 });
  await expect(midwork).toContainText("Make the footer red, and keep the old label.");
  // The "after" message is the next task, read once this one ended (P8's queue): wait for its answer.
  await expect(page.getByTestId("transcript")).toContainText("Done: the footer link goes to the help page.", { timeout: 60_000 });
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await toTop(page, midwork);
  await both("07-message-read-mid-work");

  // ─── Task 3: the same question in a new task: not asked; the remembered answer is told as data ───
  load([calls({ name: "ask_user", args: { title: "The database", questions: [{ ...DB, question: "Which database should the new app use?" }] } }), say("Using SQLite, as you answered before.")]);
  await page.locator("#composer").fill("Add a second app beside this one.");
  await page.getByTestId("send-button").click();
  const gated = page.locator("[data-row=notice][data-notice=ask]", { hasText: "Not asked: you answered this before" });
  await expect(gated).toContainText("Not asked: you answered this before", { timeout: 60_000 });
  await expect(gated).toContainText("→ SQLite");
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });
  await toTop(page, gated);
  await both("08-answered-before");
});
