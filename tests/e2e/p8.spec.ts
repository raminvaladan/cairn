/**
 * P8 proofs on the packaged app (brief §12 P8, proof 4): on a plain Node script sample, the whole path through the
 * real window, core, tools and checks, every model reply from the scripted fake on 7313 (no network, no real key):
 * detect the checks, confirm them once, run a task that breaks a test, the verify loop catches it and feeds it back,
 * the scripted model fixes it, and the proof card says what really ran. Then: learning mode, the queue, the Changes
 * tab (aggregate, a line comment, a hunk revert with the exact bytes back), the Proof tab, the home page, the
 * overnight board, the work-ended notification's log line, and P7's three defects:
 *   a. the "Edit file" row shows the real "+1 −1", not "+0 −0";
 *   b. after the turn ends, a task the model never closed reads "Not finished", with no spinner;
 *   c. a refused ".env" read is "Refused" in the Context tab, not "File .env".
 * Every new surface is captured in both themes (artifacts/p8/), each state light then dark.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, logLines, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount as addAccount, answerFolderDialog, calls, contract, say, script as load, type Turn } from "./live.js";
import { recordMetric } from "./metrics.js";

const OUT = "artifacts/p8";
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let project: string;

/** The Node script sample: `npm run test` is `node --test`, three tests; `sum` has room between its two ends. */
const SUM = `function sum(a, b) {\n  return a + b;\n}\n${Array.from({ length: 12 }, (_, i) => `// note ${i + 1}\n`).join("")}\nmodule.exports = { sum };\n`;
function makeSample(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-p8-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "node-script", private: true, scripts: { test: "node --test" } }, null, 2));
  writeFileSync(join(dir, "src", "sum.js"), SUM);
  writeFileSync(
    join(dir, "test", "sum.test.js"),
    'const test = require("node:test");\nconst assert = require("node:assert");\nconst { sum } = require("../src/sum.js");\n\ntest("adds", () => assert.equal(sum(2, 3), 5));\ntest("negative", () => assert.equal(sum(2, -3), -1));\ntest("zero", () => assert.equal(sum(7, 0), 7));\n',
  );
  writeFileSync(join(dir, ".env"), "API_TOKEN=placeholder-not-a-real-token\n");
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

async function capture(app: CairnApp, file: string): Promise<string> {
  const png = await bounded(`capture ${file}`, 20_000, () =>
    app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("app://cairn/index.html"));
      return (await win?.webContents.capturePage())?.toPNG().toString("base64");
    }),
  );
  if (!png) throw new Error("no capture");
  mkdirSync(OUT, { recursive: true });
  const out = join(OUT, file);
  writeFileSync(out, Buffer.from(png, "base64"));
  return out;
}

test("P8 in the packaged app: checks detected and confirmed once, a broken test caught, fed back, fixed, and a true proof card; learning, queue, Changes, home, board; P7's three defects", async () => {
  test.setTimeout(420_000);
  project = makeSample();
  const file = join(project, "src", "sum.js");
  current = await launch();
  const { app, page, dataDir } = current;
  const shots: string[] = [];
  const both = async (name: string, ms = 450) => {
    for (const theme of ["light", "dark"] as const) {
      await setTheme(app, page, theme);
      await settle(page, ms);
      shots.push(await capture(app, `${theme}-${name}.png`));
    }
  };
  const t: Record<string, number> = {};
  const started = Date.now();
  await addAccount(page, fake);
  await answerFolderDialog(app, project);

  // ─── Detect the checks, confirm them once ───
  await page.getByTestId("empty-action").click();
  // P13 (D-P13-06): learning mode is on by default now. Task 1 is written for it off, so it is turned off here, and
  // Task 2 turns it on again as before.
  await expect(page.getByTestId("learning-toggle")).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  await page.getByTestId("learning-toggle").click();
  await expect(page.getByTestId("learning-toggle")).toHaveAttribute("aria-pressed", "false");
  const card = page.getByTestId("checks-card");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("npm run test");
  await expect(card).toContainText('package.json script "test"');
  await both("01-checks-detected");
  await page.getByTestId("checks-confirm").click();
  await expect(card).toBeHidden();

  // Accept edits: the edits run without a question; reading .env still asks (it looks like credentials).
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-accept_edits").click();

  // ─── Task 1: a change that breaks a test; the model leaves its first task "in progress" (defect b) ───
  const turns1: Turn[] = [
    // SP2: the task's criteria first (the gate refuses a change before them where checks define done).
    contract("The tests still pass after sum is simplified"),
    calls(
      { name: "task_list", args: { items: [{ text: "Simplify sum", state: "in_progress" }, { text: "Check the tests", state: "pending" }] } },
      { name: "edit_file", args: { path: "src/sum.js", old: "return a + b;", new: "return a - b;" } },
    ),
    say("Done: simplified sum."),
    calls({ name: "edit_file", args: { path: "src/sum.js", old: "return a - b;", new: "return a + b;" } }),
    say("Fixed the sign; sum adds again."),
  ];
  load(fake, turns1);
  await page.locator("#composer").fill("Simplify the sum function");
  await page.getByTestId("send-button").click();
  t["sent"] = Date.now() - started;

  // The verify loop: round 1 fails and is fed back; round 2 passes; the card is written from the log.
  await expect(page.locator("[data-row=check][data-state=failed]")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("[data-row=feedback]")).toBeVisible({ timeout: 30_000 });
  const proof = page.getByTestId("proof-card").last();
  await expect(proof).toBeVisible({ timeout: 60_000 });
  t["cardShown"] = Date.now() - started;
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 20_000 });
  await expect(proof).toHaveAttribute("data-verdict", "done");
  const line = proof.locator("[data-testid=proof-check][data-kind=test]");
  await expect(line).toHaveAttribute("data-result", "passed");
  await expect(line).toContainText("3 passed · 0 failed");
  await expect(line).toContainText("exit 0");
  await expect(page.locator("[data-row=notice][data-notice=done]").first()).toContainText("Done when the tests pass.");
  await expect(page.locator("[data-row=notice][data-notice=verify]").first()).toContainText("Tests failed: sent back to the model to fix (round 1).");
  // Compare with the log: the card's test line is the last check.result, and its exit code matches.
  const sessionId = (await page.getByTestId("session").getAttribute("data-session"))!;
  const read = (await page.evaluate(async (id) => (await window.cairn.sessions.op({ op: "read", sessionId: id })) as unknown, sessionId)) as { ok: boolean; result: { events: { type: string; payload: Record<string, unknown> }[] } };
  expect(read.ok).toBe(true);
  const results = read.result.events.filter((e) => e.type === "check.result").map((e) => e.payload);
  expect(results.map((r) => [r["ok"], r["exitCode"] === 0])).toEqual([[false, false], [true, true]]);
  expect((results[0]!["counts"] as { failed: number }).failed).toBe(2);
  expect(readFileSync(file, "utf8")).toBe(SUM);

  // Defect a: the edit row shows the real counts.
  await expect(page.locator("[data-row=tool][data-tool=edit_file]").first()).toContainText("+1 −1");
  // Defect b: the turn ended; the task the model never closed reads "Not finished", and nothing spins.
  const strip = page.getByTestId("task-strip");
  await expect(strip).toContainText("Not finished");
  await strip.getByRole("button").first().click();
  await expect(strip.getByRole("img", { name: "In progress" })).toHaveCount(0);
  await expect(strip.getByRole("img", { name: "Not finished" }).first()).toBeVisible();
  // The fed-back check row and the feedback row, opened.
  await page.locator("[data-row=check][data-state=failed]").getByRole("button").first().click();
  await both("02-verify-loop-and-proof-card", 700);
  await strip.getByRole("button").first().click();
  await page.locator("[data-row=check][data-state=failed]").getByRole("button").first().click();

  // The work-ended notification decided (the window is in front here, so it is logged, not shown).
  await expect.poll(() => logLines(dataDir, "main").some((l) => l["msg"] === "work ended")).toBe(true);
  const notice = logLines(dataDir, "main").find((l) => l["msg"] === "work ended")!;
  expect(notice["data"]).toMatchObject({ status: "done" });
  expect(JSON.stringify(notice)).not.toContain("Simplify the sum");

  // ─── Task 2: learning mode on; a message queued while the checks run ───
  await page.getByTestId("learning-toggle").click();
  await expect(page.getByTestId("learning-toggle")).toHaveAttribute("aria-pressed", "true");
  load(fake, [
    contract("sum is documented and exported as add, and the tests still pass"),
    calls(
      { name: "edit_file", args: { path: "src/sum.js", old: "function sum(a, b) {", new: "// Adds two numbers.\nfunction sum(a, b) {" } },
      { name: "edit_file", args: { path: "src/sum.js", old: "module.exports = { sum };", new: "module.exports = { sum, add: sum };" } },
    ),
    say("Documented sum and exported it as add too."),
    say("I added a one-line comment above `sum` in `src/sum.js` so its purpose is plain, and exported it again under the name `add`. The tests check that it adds two numbers, a negative and zero; all three passed after the change.", true),
    say("You are welcome."),
  ]);
  await page.locator("#composer").fill("Document sum and also export it as add");
  await page.getByTestId("send-button").click();
  await expect(page.locator("[data-row=check][data-state=running]")).toBeVisible({ timeout: 60_000 });
  await page.locator("#composer").fill("Thanks, that is all.");
  await page.getByTestId("queue-button").click();
  await expect(page.getByTestId("queue")).toContainText("Thanks, that is all.");
  await both("03-queue-while-checks-run", 250);
  await expect(page.locator("[data-row=assistant][data-learning]")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("lessons-used")).toContainText("none recorded");
  await expect(page.locator("[data-row=user][data-source=queue]")).toContainText("Thanks, that is all.", { timeout: 60_000 });
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(page.getByTestId("queue")).toBeHidden();
  await page.locator("[data-row=assistant][data-learning]").scrollIntoViewIfNeeded();
  await both("04-learning-explanation");

  // ─── The Changes tab: one diff per file across steps, a line comment, a hunk revert ───
  await page.getByTestId("proof-review").last().click();
  await expect(page.getByRole("tab", { name: "Changes" })).toHaveAttribute("aria-selected", "true");
  const changed = page.getByTestId("change-file").first();
  await expect(changed).toHaveAttribute("data-status", "modified");
  await expect(changed.getByTestId("hunk")).toHaveCount(2);
  await changed.locator("[data-testid=line-comment][data-line='1'][data-side=new]").click();
  await page.getByTestId("comment-text").fill("Say what it returns, too.");
  await both("05-changes-comment");
  await page.getByTestId("comment-save").click();
  await expect(page.getByTestId("pending-comments")).toContainText("1 comment");
  const beforeRevert = readFileSync(file, "utf8");
  await changed.getByTestId("hunk").nth(1).getByTestId("revert-hunk").click();
  await expect(page.getByTestId("revert-dialog")).toBeVisible();
  await both("06-revert-dialog");
  await page.getByTestId("revert-confirm").click();
  const expected = beforeRevert.replace("module.exports = { sum, add: sum };", "module.exports = { sum };");
  await expect.poll(() => sha(readFileSync(file))).toBe(sha(Buffer.from(expected, "utf8")));
  await expect(page.getByTestId("change-file").first().getByTestId("hunk")).toHaveCount(1);
  // The comment reaches the model's next request with the file and the line.
  load(fake, [say("I will say what sum returns in its comment.")]);
  await page.getByTestId("send-comments").click();
  await expect(page.locator("[data-row=assistant]").last()).toContainText("what sum returns", { timeout: 30_000 });
  const sentBody = fake.requests.at(-1)!.body;
  expect(sentBody).toContain("commented on src\\\\sum.js, line 1");
  expect(sentBody).toContain("Say what it returns, too.");
  expect(sentBody).toContain("reverted one hunk of src\\\\sum.js");
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });

  // ─── The Proof tab ───
  await page.getByRole("tab", { name: "Proof" }).click();
  await expect(page.getByTestId("proof-panel").getByTestId("proof-card")).toHaveCount(2);
  await both("07-proof-tab");

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("panel")).toHaveCount(0);

  // ─── Defect c: a refused .env read in the Context tab ───
  load(fake, [calls({ name: "read_file", args: { path: ".env" } }), say("I did not read the file.")]);
  await page.locator("#composer").fill("Read the env file");
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("credentials-question")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("credentials-question").getByRole("button", { name: "Don't read it" }).click();
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await page.getByTestId("context-meter").click();
  const panel = page.getByTestId("context-panel");
  await expect(panel).toContainText("Refused");
  await expect(panel).toContainText(".env · not read");
  await expect(panel).not.toContainText(/File\s*\.env/);
  await both("08-context-refused-read");

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("panel")).toHaveCount(0);

  // ─── The "done when" menu ───
  await page.getByRole("button", { name: "Checks that define done" }).click();
  await expect(page.getByRole("menuitem", { name: /Tests: npm run test/ })).toBeVisible();
  await both("09-done-menu", 300);
  await page.keyboard.press("Escape");

  // ─── The project's home page ───
  await page.getByTestId("home-button").first().click();
  const home = page.getByTestId("home-page");
  await expect(home).toBeVisible();
  await expect(page.getByTestId("home-branch")).toContainText("main");
  await expect(page.getByTestId("home-checks")).toContainText("npm run test");
  await expect(page.getByTestId("home-checks")).toContainText("Passed");
  await expect(page.getByTestId("home-recent").getByTestId("page-session-row")).toHaveCount(1);
  await both("10-home-page");

  // ─── The overnight board ───
  await page.getByTestId("board-button").click();
  await expect(page.getByTestId("board-done").getByTestId("page-session-row")).toHaveCount(1);
  await both("11-overnight-board");

  // ─── Confirmed once: a new session in the same folder is not asked again ───
  await page.getByRole("button", { name: `New session in ${project.split(/[\\/]/).at(-1)!}` }).click();
  await settle(page, 600);
  await expect(page.getByTestId("checks-card")).toHaveCount(0);
  await expect(page.getByTestId("send-button")).toBeVisible();

  t["total"] = Date.now() - started;
  recordMetric("p8-path", t);
  expect(shots.length).toBe(22);
});
