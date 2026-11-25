/**
 * SP1 on the packaged app (Ramin's policy item 21): on a Vitest sample project, through the real window, core, tools
 * and checks, every model reply from the scripted fake on 7313. Task 1: the rounds run only the affected tests
 * (the test files that import the changed file, by Cairn's own scan), the failing round gives the first failure, and the whole suite runs once at the end; the proof
 * card says which was which. Task 2: a command Cairn has timed before shows "… of about N s" while it runs. Task 3: on
 * "battery" (the e2e stand-in, D-SP1-06) an ordinary check runs and passes with no power warning on its row or the card:
 * the rule changed by Ramin's decision in SP2 (only a check the person marked timing-sensitive is warned about and held;
 * tests/e2e/sp2.spec.ts). Every state is captured light then dark (artifacts/sp1/).
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount as addAccount, answerFolderDialog, calls, contract, say, script as load } from "./live.js";
import { ROOT } from "./paths.js";

const OUT = "artifacts/sp1";
const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let project: string;
const battery = join(mkdtempSync(join(tmpdir(), "cairn-e2e-sp1-power-")), "battery.txt");

const SLUG = 'export function slug(title: string): string {\n  return title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");\n}\n';
function makeSample(dir: string): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  // A real git repository (item 21.6 compares the project's state through git's own file list).
  execFileSync("git", ["init", "-q", dir], { windowsHide: true });
  execFileSync("git", ["-C", dir, "ls-files", "--cached", "--others", "--exclude-standard"], { windowsHide: true });
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "slugs", private: true, type: "module", scripts: { test: "vitest run", package: 'node -e "setTimeout(() => {}, 25000)"' } }, null, 2));
  writeFileSync(join(dir, "src", "slug.ts"), SLUG);
  writeFileSync(join(dir, "src", "slug.test.ts"), 'import { expect, it } from "vitest";\nimport { slug } from "./slug.js";\n\nit("joins words", () => expect(slug("Hello World")).toBe("hello-world"));\nit("drops punctuation", () => expect(slug("Ready, set: go!")).toBe("ready-set-go"));\nit("trims", () => expect(slug("  spaced  ")).toBe("spaced"));\n');
  writeFileSync(join(dir, "src", "money.ts"), "export function cents(n: number): number {\n  return Math.round(n * 100);\n}\n");
  writeFileSync(join(dir, "src", "money.test.ts"), 'import { expect, it } from "vitest";\nimport { cents } from "./money.js";\n\nit("rounds to cents", () => expect(cents(1.234)).toBe(123));\nit("keeps whole units", () => expect(cents(2)).toBe(200));\n');
  // The repository's node_modules (Vitest), linked, not installed.
  const link = spawnSync("cmd.exe", ["/d", "/c", "mklink", "/J", join(dir, "node_modules"), join(ROOT, "node_modules")], { windowsHide: true, encoding: "utf8" });
  if (link.status !== 0) throw new Error(`could not link node_modules: ${link.stderr || link.stdout}`);
}

test.beforeAll(async () => {
  // This fixture only uses local Git. Electron's Windows utility process drops empty values from the host's Git overlays.
  for (const name of Object.keys(process.env)) {
    if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/i.test(name)) delete process.env[name];
  }
  await fake.start(7313);
});
test.afterAll(async () => {
  await fake.stop();
  rmSync(join(battery, ".."), { recursive: true, force: true });
});
test.afterEach(async () => {
  if (current) await closeApp(current.app);
  current = undefined;
  // The junction first, so nothing under the repository's node_modules is touched.
  spawnSync("cmd.exe", ["/d", "/c", "rmdir", join(project, "node_modules")], { windowsHide: true });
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

test("SP1 in the packaged app: affected tests in the rounds and the whole suite once at the end, the first failure, a command's expected time, and the machine guard", async () => {
  test.setTimeout(480_000);
  project = mkdtempSync(join(tmpdir(), "cairn-e2e-sp1-"));
  makeSample(project);
  // Mains at first (BatteryStatus 2), so the check's time is remembered; task 3 switches it.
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
  const card = page.getByTestId("checks-card");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText("npm run test");
  await page.getByTestId("checks-confirm").click();
  await expect(card).toBeHidden();
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-bypass").click();
  await page.getByTestId("bypass-dialog").getByRole("button", { name: "Switch to Bypass" }).click();

  // ─── Task 1: a change that breaks slug's tests; the rounds run only slug's tests; the whole suite at the end ───
  load(fake, [
    // SP2: each task's criteria before its first change (the gate refuses a change before them where checks define done).
    contract("Slugs use underscores and the tests pass"),
    calls({ name: "edit_file", args: { path: "src/slug.ts", old: 'replace(/[^a-z0-9]+/g, "-")', new: 'replace(/[^a-z0-9]+/g, "_")' } }),
    say("Done: underscores."),
    calls({ name: "edit_file", args: { path: "src/slug.ts", old: 'replace(/[^a-z0-9]+/g, "_")', new: 'replace(/[^a-z0-9]+/g, "-")' } }),
    say("Back to hyphens: the tests expect them."),
  ]);
  await page.locator("#composer").fill("Use underscores in slugs");
  await page.getByTestId("send-button").click();
  const proof = page.getByTestId("proof-card").last();
  await expect(proof).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  await expect(proof).toHaveAttribute("data-verdict", "done");
  await expect(proof.getByTestId("proof-scope")).toHaveText("Affected tests: 1 changed file, 2 times; whole suite: once, at the end.");
  await expect(proof.locator("[data-testid=proof-check][data-kind=test]")).toContainText("5 passed · 0 failed");
  const rows = page.locator("[data-row=check]");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute("data-scope", "affected");
  await expect(rows.nth(0)).toContainText("Tests · round 1 · affected tests (1 changed file)");
  await expect(rows.nth(2)).toContainText("Tests · round 2 · whole suite, once at the end");
  // The failed round, opened: how it ran, and the first failure the model was given.
  await rows.nth(0).getByRole("button").first().click();
  // The opened round at the top of the view, so the shot shows how it ran and the first failure.
  await rows.nth(0).evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect(page.locator("[data-row=feedback]").first()).toContainText("with the first failure of each");
  await expect(rows.nth(0).getByTestId("check-facts")).toContainText('Ran as npm run test -- "src/slug.test.ts" --bail=1');
  await expect(rows.nth(0).getByTestId("check-excerpt")).toContainText("FAIL");
  await both("01-affected-rounds-first-failure", 700);
  await rows.nth(0).getByRole("button").first().click();
  await proof.scrollIntoViewIfNeeded();
  await both("02-proof-card-scope");

  // ─── Task 2: a command run twice; the second time its row shows what it took here ───
  const slow = 'node -e "setTimeout(() => {}, 6000)"';
  load(fake, [contract("Both runs finish and the project tests pass"), calls({ name: "run_command", args: { command: slow } }), calls({ name: "run_command", args: { command: slow } }), say("Waited twice.")]);
  await page.locator("#composer").fill("Wait for six seconds, twice");
  await page.getByTestId("send-button").click();
  const commands = page.locator("[data-row=tool][data-tool=run_command]");
  await expect(commands).toHaveCount(2, { timeout: 60_000 });
  await expect(commands.nth(1)).toHaveAttribute("data-state", "running", { timeout: 30_000 });
  await expect(commands.nth(1)).toContainText(/of about \d+(\.\d)? s/);
  await both("03-command-expected-time", 300);
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 60_000 });

  // ─── Task 3: on battery, an ordinary check: it runs and passes, and no power warning is shown (Ramin, SP2: Cairn must not
  // push people to keep a laptop plugged in; only a check marked timing-sensitive is warned about, in sp2.spec.ts) ───
  writeFileSync(battery, "1");
  load(fake, [contract("Cents round with care and the tests pass"), calls({ name: "edit_file", args: { path: "src/money.ts", old: "return Math.round(n * 100);", new: "return Math.round(n * 100 + Number.EPSILON);" } }), say("Rounded with care.")]);
  await page.locator("#composer").fill("Round cents with care");
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 120_000 });
  const last = page.getByTestId("proof-card").last();
  await expect(last).toHaveAttribute("data-verdict", "done");
  await expect(last.getByTestId("proof-machine")).toHaveCount(0);
  await expect(page.locator("[data-row=check]").last()).toHaveAttribute("data-state", "done");
  await expect(page.locator("[data-row=check]").last().getByTestId("machine-warning")).toHaveCount(0);
  // The conditions are still said beside the time (item 22.2), in plain words and not as a warning.
  await expect(last.getByTestId("proof-check-sample").first()).toContainText("on battery");
  await last.scrollIntoViewIfNeeded();
  await both("04-on-battery-no-warning");

  // ─── Task 4: changed and changed back: exactly the version the last whole run passed on. Not run again. ───
  writeFileSync(battery, "2");
  load(fake, [
    contract("cents is as it was, and the tests pass"),
    calls({ name: "edit_file", args: { path: "src/money.ts", old: "Number.EPSILON", new: "0" } }),
    calls({ name: "edit_file", args: { path: "src/money.ts", old: "n * 100 + 0", new: "n * 100 + Number.EPSILON" } }),
    say("Tried it without the epsilon and put it back."),
  ]);
  await page.locator("#composer").fill("Try it without the epsilon, then put it back");
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 120_000 });
  const again = page.getByTestId("proof-card").last();
  await expect(again).toHaveAttribute("data-verdict", "done");
  await expect(again.locator("[data-testid=proof-check][data-kind=test]")).toContainText(/Green on this version at \d\d:\d\d, not re-run/);
  await expect(again.getByTestId("proof-not-rerun")).toBeVisible();
  const greenRow = page.locator("[data-row=check]").last();
  await expect(greenRow).toContainText(/not re-run, green at \d\d:\d\d/);
  await expect(again.getByTestId("proof-check-note")).toContainText("not re-run: these are that run's counts.");
  await greenRow.getByRole("button").first().click();
  await expect(greenRow.getByTestId("check-facts")).toContainText("Not run again: it passed on exactly this version");
  await both("05-not-rerun-row", 600);
  await greenRow.getByRole("button").first().click();
  await again.scrollIntoViewIfNeeded();
  await both("06-not-rerun-card");
  await again.getByTestId("proof-forget-green").click();
  await expect(again.getByTestId("proof-not-rerun")).toHaveAttribute("data-state", "done");

  // ─── Task 5: one heavy job at a time across sessions. This session packages for 25 s; a second session's tests wait ───
  load(fake, [
    contract("The packaging command completes and the project tests pass"),
    calls({ name: "run_command", args: { command: "npm run package", timeoutMs: 120000 } }),
    // The second session's task sets its criteria first, while the first session's command runs.
    contract("cents reads 100 times n first, and the tests pass"),
    calls({ name: "edit_file", args: { path: "src/money.ts", old: "n * 100 + Number.EPSILON", new: "100 * n + Number.EPSILON" } }),
    say("Reordered."),
    say("Packaged."),
  ]);
  await page.locator("#composer").fill("Package the app");
  await page.getByTestId("send-button").click();
  await expect(page.locator("[data-row=tool][data-tool=run_command]").last()).toHaveAttribute("data-state", "running", { timeout: 30_000 });
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await page.getByTestId("empty-action").click();
  await page.locator("#composer").fill("Write 100 times n first");
  await page.getByTestId("send-button").click();
  const waiting = page.locator("[data-row=notice]").filter({ hasText: "Waiting for" });
  await expect(waiting).toBeVisible({ timeout: 60_000 });
  await expect(waiting).toContainText("Waiting for npm run package in \u201cUse underscores in slugs\u201d to finish");
  await expect(waiting).toContainText("so two heavy jobs do not run together.");
  await both("07-waiting-for-another-session", 300);
  // The first session's job ends; this session's tests run then, and its card is done.
  await expect(page.getByTestId("proof-card").last()).toHaveAttribute("data-verdict", "done", { timeout: 120_000 });
  await expect(page.locator("[data-row=notice]").filter({ hasText: "for another session\u2019s heavy job" })).toBeVisible();
});
