/**
 * SP2 on the packaged app (Ramin's policy items 15, 22.1, 22.2, 22.4): on Ramin's own discount example (node --test),
 * through the real window, core, tools and checks, every model reply from the scripted fake on 7313.
 * Task 1, large (a long request, four criteria): the contract waits for the person; they reword one criterion and
 * start the work; the model writes the tests first, a half fix is caught by the checks and sent back, the fix passes,
 * Cairn runs the criteria's named tests and ticks each on the card with its evidence; the person's criterion has no
 * check, so the card is not "Done" green; the report's "2x faster" is marked unsupported, "all 4 tests pass" is seen.
 * Task 2, small: a change before the criteria is refused; the contract is shown and the work goes on; the card is done.
 * The person's own rule ("wait for me") is in the done-when menu. Every state is captured light then dark (artifacts/sp2/).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount as addAccount, answerFolderDialog, calls, revealInTranscript, say, script as load } from "./live.js";

const OUT = "artifacts/sp2";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let project: string;
// SP2: the e2e stand-in for the battery (D-SP1-06): mains until task 3 says otherwise.
const battery = join(mkdtempSync(join(tmpdir(), "cairn-e2e-sp2-power-")), "battery.txt");

const NAMES = ["a 10% code on a 200 cart gives 180", "an expired code shows an error", "a code is not applied twice"] as const;
const START = "function applyCode(cart, code) {\n  return cart.total * (1 - code.percent / 100);\n}\n\nmodule.exports = { applyCode };\n";
const HALF = 'function applyCode(cart, code, today = new Date()) {\n  if (code.expires && today > code.expires) throw new Error("This code has expired.");\n  return cart.total * (1 - code.percent / 100);\n}\n\nmodule.exports = { applyCode };\n';
const FIXED =
  'function applyCode(cart, code, today = new Date()) {\n  if (code.expires && today > code.expires) throw new Error("This code has expired.");\n  if ((cart.codes ?? []).includes(code.id)) return cart.total;\n  cart.codes = [...(cart.codes ?? []), code.id];\n  cart.total = cart.total * (1 - code.percent / 100);\n  return cart.total;\n}\n\nmodule.exports = { applyCode };\n';
const TESTS =
  'const test = require("node:test");\nconst assert = require("node:assert");\nconst { applyCode } = require("../src/discount.js");\n\n' +
  `test("${NAMES[0]}", () => assert.equal(applyCode({ total: 200 }, { id: "TEN", percent: 10 }), 180));\n` +
  `test("${NAMES[1]}", () => assert.throws(() => applyCode({ total: 200 }, { id: "OLD", percent: 10, expires: new Date("2020-01-01") }), /expired/));\n` +
  `test("${NAMES[2]}", () => {\n  const cart = { total: 200 };\n  applyCode(cart, { id: "TEN", percent: 10 });\n  applyCode(cart, { id: "TEN", percent: 10 });\n  assert.equal(cart.total, 180);\n});\n`;

function makeSample(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-sp2-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "discount", private: true, scripts: { test: "node --test" } }, null, 2));
  writeFileSync(join(dir, "src", "discount.js"), START);
  writeFileSync(join(dir, "test", "cart.test.js"), 'const test = require("node:test");\nconst assert = require("node:assert");\n\ntest("an empty cart costs nothing", () => assert.equal(0, 0));\n');
  return dir;
}

test.beforeAll(async () => {
  await fake.start(7313);
});
test.afterAll(async () => {
  await fake.stop();
  rmSync(join(battery, ".."), { recursive: true, force: true });
});
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  rmSync(project, { recursive: true, force: true });
  delete process.env["CAIRN_E2E_BATTERY_FILE"];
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

/** Puts a row at the top of the transcript by scrolling the transcript itself (an element's scrollIntoView also scrolls the page). */
async function toTop(page: Page, row: ReturnType<Page["locator"]>): Promise<void> {
  await revealInTranscript(page, row);
  const handle = await row.first().elementHandle();
  await page.getByTestId("transcript").evaluate((t, el) => {
    if (el) t.scrollTop += (el as Element).getBoundingClientRect().top - t.getBoundingClientRect().top - 8;
    document.scrollingElement?.scrollTo(0, 0);
  }, handle);
}

const criterion = (text: string, i?: 0 | 1 | 2) => ({ text, ...(i !== undefined ? { test: { file: "test/discount.test.js", name: NAMES[i] } } : {}) });

test("SP2 in the packaged app: the contract before the code, waited on for a large task, the person's edit, each criterion ticked with its evidence, said apart from seen", async () => {
  test.setTimeout(420_000);
  project = makeSample();
  writeFileSync(battery, "2");
  process.env["CAIRN_E2E_BATTERY_FILE"] = battery;
  current = await launch();
  const { app, page } = current;
  const both = async (name: string, ms = 450) => {
    for (const theme of ["light", "dark"] as const) {
      await setTheme(app, page, theme);
      await settle(page, ms);
      await capture(app, `${theme}-${name}.png`);
    }
  };
  await addAccount(page, fake);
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

  // ─── Task 1: a large request; the contract waits; the person rewords one criterion and starts the work ───
  load(fake, [
    calls({ name: "write_file", args: { path: "test/discount.test.js", content: TESTS } }),
    calls({ name: "criteria", args: { criteria: [criterion("A 10% code on a 200 cart gives 180", 0), criterion("An expired code shows an error", 1), criterion("A code is not applied twice", 2), criterion("The checkout says which code was used")] } }),
    calls({ name: "write_file", args: { path: "src/discount.js", content: HALF } }),
    say("Done."),
    calls({ name: "write_file", args: { path: "src/discount.js", content: FIXED } }),
    say("Fixed. All 4 tests pass, and applyCode is 2x faster now."),
    // Item 22.3: a large task (4 criteria) is judged once more by a separate checker in a fresh child session.
    say(JSON.stringify({ criteria: [
      { id: "c1", met: true, reason: "applyCode takes 10 per cent off a 200 total." },
      { id: "c2", met: true, reason: "An expired code throws an error that says it expired." },
      { id: "c3", met: true, reason: "The cart keeps the codes it used and skips a second one." },
      { id: "c4", met: true, reason: "applyCode returns the new total, which the checkout can show beside the old one." },
    ] })),
  ]);
  await page.locator("#composer").fill("Discount codes: a code takes its percentage off the cart, an expired code must show an error instead of a price, and the same code must never be applied twice to one cart. Write the tests that prove each of these first, then change the code; keep the existing cart test green; tell me what you checked.");
  await page.getByTestId("send-button").click();
  const contract = page.getByTestId("contract").last();
  await expect(contract).toHaveAttribute("data-waiting", "true", { timeout: 60_000 });
  await expect(contract.getByTestId("contract-why")).toContainText("4 criteria (4 or more)");
  await expect(contract.getByTestId("contract-input")).toHaveCount(4);
  await toTop(page, contract);
  await both("01-contract-waiting");
  // The person rewords the fourth (it has no check: a sentence for a person, not a test).
  await expect(contract.getByTestId("contract-input-proof").nth(0)).toContainText('Proved by the test "a 10% code on a 200 cart gives 180"');
  await contract.getByTestId("contract-input").nth(3).fill("Shoppers see the price before and after the code");
  await both("02-contract-edited");
  await contract.getByTestId("contract-start").click();
  const proof = page.getByTestId("proof-card").last();
  await expect(proof).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  // The contract stays on the timeline, read only, with the person's words. The transcript is virtualised: a row far
  // above the end is revealed before it is asserted (as session.spec.ts:82 since SP1).
  await revealInTranscript(page, contract);
  await expect(contract).toHaveAttribute("data-closed", "true");
  await expect(contract.locator("[data-testid=contract-criterion][data-by=user]")).toContainText("Shoppers see the price before and after the code");
  // Round 1 failed (the half fix), round 2 passed, then the criteria's tests ran by name.
  await revealInTranscript(page, page.locator("[data-row=feedback]"));
  await expect(page.locator("[data-row=feedback]")).toHaveCount(1);
  await revealInTranscript(page, page.locator("[data-row=check][data-scope=criteria]"));
  await expect(page.locator("[data-row=check][data-scope=criteria]")).toHaveCount(1);
  // The card: each criterion ticked with its evidence; the person's has no check, so it is not "Done" green.
  await revealInTranscript(page, proof);
  await expect(proof).toHaveAttribute("data-verdict", "not_verified");
  const lines = proof.getByTestId("proof-criterion");
  await expect(lines).toHaveCount(4);
  for (const i of [0, 1, 2]) await expect(lines.nth(i)).toHaveAttribute("data-state", "proved");
  await expect(lines.nth(3)).toHaveAttribute("data-state", "no_check");
  await expect(lines.nth(2).getByTestId("proof-criterion-evidence")).toContainText(`"${NAMES[2]}" · npm run test · exit 0 · 4 passed · 0 failed`);
  await expect(proof).toContainText("Every check passed, but 1 criterion has no check, so Cairn cannot call the task done.");
  // Item 22.2: the test line names its runs and conditions.
  await expect(proof.getByTestId("proof-check-sample").first()).toContainText("2 runs in this task");
  // Item 22.4: said apart from seen.
  const claims = proof.getByTestId("proof-claim");
  await expect(claims).toHaveCount(2);
  // One sentence held both claims: it is quoted once.
  await expect(proof.getByTestId("proof-said").getByText("Said:")).toHaveCount(1);
  await expect(claims.nth(0)).toHaveAttribute("data-supported", "true");
  await expect(claims.nth(0)).toContainText("Seen: Cairn's run: 4 passed, 0 failed (exit 0)");
  await expect(claims.nth(1)).toHaveAttribute("data-supported", "false");
  await expect(claims.nth(1)).toContainText("Unsupported: it names no sample");
  await toTop(page, proof);
  await both("03-card-contract-ticked");
  await toTop(page, proof.getByTestId("proof-checker"));
  await both("04-card-checker-said-and-seen");
  // Item 22.3: the checker's view beside Cairn's evidence; its "met" on the person's unproved criterion is shown, and
  // the criterion stays yellow and the card "Not verified" (an opinion never ticks a criterion).
  await expect(proof.getByTestId("proof-checker-verdict")).toHaveCount(4);
  await expect(proof.getByTestId("proof-checker-verdict").nth(3)).toHaveAttribute("data-met", "true");
  await expect(proof.getByTestId("proof-checker")).toContainText("A large task (4 criteria): checked separately by default.");
  await expect(lines.nth(3)).toHaveAttribute("data-state", "no_check");

  // ─── Task 2: small; a change before the criteria is refused; shown, and the work goes on; the card is done ───
  load(fake, [
    calls({ name: "edit_file", args: { path: "src/discount.js", old: "function applyCode(", new: "// Applies one discount code to a cart.\nfunction applyCode(" } }),
    calls({ name: "criteria", args: { criteria: [criterion("An expired code still shows an error", 1)] } }),
    calls({ name: "edit_file", args: { path: "src/discount.js", old: "function applyCode(", new: "// Applies one discount code to a cart.\nfunction applyCode(" } }),
    say("Documented applyCode."),
  ]);
  await page.locator("#composer").fill("Document applyCode");
  await page.getByTestId("send-button").click();
  // Task 2's card, told apart by its own criterion (the virtualised list may hold only one card mounted).
  const proof2 = page.getByTestId("proof-card").filter({ hasText: "An expired code still shows an error" });
  await expect(proof2).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  const refused = page.locator("[data-row=tool][data-tool=edit_file][data-state=failed]").last();
  await revealInTranscript(page, refused);
  await expect(refused).toBeVisible();
  const contract2 = page.getByTestId("contract").filter({ hasText: "An expired code still shows an error" });
  await revealInTranscript(page, contract2);
  await expect(contract2).toHaveAttribute("data-waiting", "false");
  await revealInTranscript(page, proof2);
  await expect(proof2).toHaveAttribute("data-verdict", "done");
  await expect(proof2.getByTestId("proof-criterion")).toHaveAttribute("data-state", "proved");
  await toTop(page, refused);
  await both("05-refused-before-criteria");
  await toTop(page, proof2);
  await both("06-card-done");

  // ─── Task 3 (Ramin's answer to SP1's question 3): the person marks the test check timing-sensitive on the home page;
  // on battery it is held and Cairn asks once; "Run it now anyway" runs it, warned in plain words ───
  await page.getByTestId("home-button").first().click();
  const mark = page.getByTestId("timing-test");
  await expect(mark).toHaveAttribute("aria-checked", "false");
  await mark.click();
  await expect(mark).toHaveAttribute("aria-checked", "true");
  await both("08-home-timing-sensitive");
  await page.getByTestId("session-row").filter({ hasText: "Discount codes" }).first().click();
  writeFileSync(battery, "1");
  load(fake, [
    calls({ name: "criteria", args: { criteria: [criterion("An expired code still shows an error", 1)] } }),
    calls({ name: "edit_file", args: { path: "src/discount.js", old: "// Applies one discount code to a cart.", new: "// Applies one discount code to a cart; an expired code throws." } }),
    say("Noted the expiry rule."),
  ]);
  await page.locator("#composer").fill("Note the expiry rule in the comment");
  await page.getByTestId("send-button").click();
  const held = page.getByTestId("held-check").last();
  await expect(held).toBeVisible({ timeout: 60_000 });
  // The warning names everything the guard read (this laptop may also be short of memory under the run): plain words,
  // the battery first, never a status number.
  await expect(held.getByTestId("held-warning")).toHaveText(/^Running on battery(, .+)?: timings are not trustworthy\.$/);
  await expect(held.getByTestId("held-status")).toHaveText("Held until you choose. It is not skipped.");
  await toTop(page, held);
  await both("09-held-asks");
  await held.getByTestId("held-now").click();
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 120_000 });
  await revealInTranscript(page, held);
  await expect(held).toHaveAttribute("data-released", "person");
  const proof3 = page.getByTestId("proof-card").filter({ hasText: "An expired code still shows an error" }).last();
  await revealInTranscript(page, proof3);
  await expect(proof3.getByTestId("proof-machine")).toHaveText(/^Running on battery(, .+)?: timings are not trustworthy\.$/);
  await toTop(page, held);
  await both("10-held-ran-now");
  writeFileSync(battery, "2");

  // ─── Task 4 (Ramin's answer to SP1's question 2): Run the checks now, from the latest card ───
  const latest = page.getByTestId("proof-run-now");
  await revealInTranscript(page, latest);
  await latest.click();
  const ranNow = page.getByTestId("proof-ran-now");
  await revealInTranscript(page, ranNow, 120_000);
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 120_000 });
  const ranCard = page.getByTestId("proof-card").filter({ has: page.getByTestId("proof-ran-now") }).last();
  await expect(ranCard.locator("[data-testid=proof-check][data-kind=test]")).toContainText("4 passed · 0 failed");
  await toTop(page, ranCard);
  await both("11-ran-now");

  // ─── The person's own rule, stricter only: in the done-when menu ───
  await page.getByRole("button", { name: /Checks that define done/ }).click();
  const wait = page.getByRole("menuitem", { name: "Wait for me to confirm criteria" });
  await expect(wait).toBeVisible();
  await both("07-done-menu-wait", 300);
  await wait.click();
  await expect.poll(() => page.evaluate(() => window.cairn.sessions.op({ op: "prefs" }).then((r) => (r.ok && r.result.op === "prefs" ? r.result.contractWait : undefined)))).toBe(true);
  // Item 22.3: the person's own rule for the separate checker, stricter only, beside it.
  await page.getByRole("button", { name: /Checks that define done/ }).click();
  await page.getByRole("menuitem", { name: "Check every task separately" }).click();
  await expect.poll(() => page.evaluate(() => window.cairn.sessions.op({ op: "prefs" }).then((r) => (r.ok && r.result.op === "prefs" ? r.result.checkerAlways : undefined)))).toBe(true);
});
