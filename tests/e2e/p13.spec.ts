/**
 * P13 — skills and the architecture gate in the packaged app, with every model reply from the scripted fake (7313).
 * No real provider or key; the skill installed is a fixture written in the public SKILL.md format (its origin is in
 * packages/core/src/skills/__fixtures__/public-format/ORIGIN.md).
 *
 *  7. The Skills page (bundled and installed, on/off, remove), a manual install from a folder with its warning, and the
 *     gate from the empty project to the first write: the write turned away, the card, the questionnaire (with a
 *     seventh question added by editing only the data file), one option alone turned away, three options, the
 *     challenge, the confirmation, docs/DECISIONS.md in the project, the write working, the decision on the home page;
 *     "Skip" in a second empty project opens writing at once.
 *  5. The loop without a ceiling, as the person sees it: the same failure three rounds in a row stops it and the card
 *     says where it is stuck.
 *  8. Screenshots of every new surface in both themes under artifacts/p13/.
 * Idle memory with the pane never opened: no session, and one session on screen.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { addFakeAccount, answerFolderDialog, calls, say, script } from "./live.js";
import { recordMetric } from "./metrics.js";
import { MiB, cairnProcesses } from "./proc.js";
import { INSTALLED_EXE } from "./paths.js";

const OUT = "artifacts/p13";
const SKILLS_SRC = resolve("packages/core/skills");
const PUBLIC_SKILL = resolve("packages/core/src/skills/__fixtures__/public-format/release-notes");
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
  delete process.env["CAIRN_SKILLS_DIR"];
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
    s.id = "p13-no-transitions";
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
  await page.evaluate(() => document.getElementById("p13-no-transitions")?.remove());
}

async function idleMemory(): Promise<number> {
  return MiB(cairnProcesses(INSTALLED_EXE).reduce((n, p) => n + p.privateBytes, 0));
}
function memoryByRole(): string {
  const by = new Map<string, number>();
  for (const p of cairnProcesses(INSTALLED_EXE)) by.set(p.role, (by.get(p.role) ?? 0) + p.privateBytes);
  return [...by].map(([r, b]) => `${r} ${MiB(b)}`).join(", ");
}
async function settled(page: Page): Promise<void> {
  await expect(page.getByTestId("session-status")).not.toHaveAttribute("data-state", "working", { timeout: 60_000 });
}
/** A new session starts in Manual: the write is asked, and allowed once (the gate itself never asks; it turns away). */
async function allowOnce(page: Page): Promise<void> {
  const q = page.getByTestId("permission-question");
  await expect(q).toBeVisible({ timeout: 60_000 });
  await q.getByRole("button", { name: "Allow once" }).click();
  await expect(q).toHaveCount(0, { timeout: 30_000 });
}
/**
 * P14 (D): waits until the composer is bound to the new folder before anything is typed. The folder dialog answers
 * through main; opening the folder re-keys the new session's view, and until P14 a message typed before that was lost
 * with the old composer, leaving the send button disabled for good (13.7 minutes of retries in the supervisor's run).
 */
async function newSessionIn(app: CairnApp, page: Page, folder: string): Promise<void> {
  await answerFolderDialog(app, folder);
  await page.keyboard.press("Control+N");
  await page.getByTestId("empty-action").click();
  await expect(page.locator("#composer"), "the composer did not bind to the folder").not.toHaveAttribute("placeholder", /Open a folder first/, { timeout: 15_000 });
}
/** A stuck send fails in seconds with a message, never after the test's whole time. */
async function send(page: Page, text: string): Promise<void> {
  await page.locator("#composer").fill(text);
  await expect(page.getByTestId("send-button"), "the send button stayed disabled after the message was typed").toBeEnabled({ timeout: 10_000 });
  await page.getByTestId("send-button").click();
}

const option = (name: string, summary: string) => ({
  name,
  summary,
  load: `${name}: holds the 2,000-at-once peak on two small servers; at ten times that, it needs a queue in front.`,
  cost: "About $40–60 a month at the start (an estimate).",
  maintenance: `${name} is widely known; developers are easy to find.`,
  aiFluency: "Models write it well.",
  breaks: "Live updates for many people at once.",
  changeCost: "Moving off it later means rewriting the data layer.",
});
const proposal = (opts: ReturnType<typeof option>[], preferred: string) =>
  say(`Here is the comparison.\n\`\`\`json\n${JSON.stringify({ assumptions: ["It is the person's own product, so it must grow.", "A peak of about 2,000 people at once during a live draw."], options: opts, preferred, spikes: "Two tiny spikes: 2,000 websocket clients on each of the first two options, measured." })}\n\`\`\``);

test("P13: the Skills page and a manual install with its warning; the architecture gate from an empty project to the first write; Skip; the stuck card", async () => {
  test.setTimeout(900_000);
  const root = mkdtempSync(join(tmpdir(), "cairn-e2e-p13-"));
  temp.push(root);
  // The bundled skills, copied, with a seventh question added by editing only the data file.
  const skillsDir = join(root, "skills");
  cpSync(SKILLS_SRC, skillsDir, { recursive: true });
  const qFile = join(skillsDir, "architecture-first", "questions.json");
  const q = JSON.parse(readFileSync(qFile, "utf8")) as { questions: unknown[] };
  q.questions.push({ id: "region", text: "Where are most of your users?", kind: "text", placeholder: "For example: one country, or worldwide" });
  writeFileSync(qFile, JSON.stringify(q, null, 2));
  process.env["CAIRN_SKILLS_DIR"] = skillsDir;
  const empty = join(root, "ticket-shop");
  const empty2 = join(root, "notes-app");
  mkdirSync(empty);
  mkdirSync(empty2);

  current = await launch();
  const { app, page } = current;
  delete process.env["CAIRN_SKILLS_DIR"];
  await page.waitForTimeout(60_000);
  const memIdle = await idleMemory();
  const memIdleRoles = memoryByRole();
  await addFakeAccount(page, fake);

  // ── The Skills page: the bundled set ──
  await page.getByTestId("skills-button").click();
  await expect(page.getByTestId("skills-page")).toBeVisible();
  await expect(page.getByTestId("skills-bundled").getByTestId("skill-row")).toHaveCount(3);
  await expect(page.getByTestId("skills-bundled")).toContainText("architecture-first");
  await expect(page.getByTestId("skills-installed")).toContainText("None yet");
  await shoot(app, page, "01-skills-page");

  // ── A manual install from a folder, with its warning ──
  await answerFolderDialog(app, PUBLIC_SKILL);
  await page.getByTestId("skill-add").click();
  const dialog = page.getByTestId("skill-install-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("skill-warning")).toContainText("Add only skills from people you trust");
  await expect(dialog.getByTestId("skill-warning")).toContainText("can never change the permission mode");
  await expect(dialog.getByTestId("skill-warning")).toContainText("scripts/group.py");
  await expect(dialog.getByTestId("skill-files")).toContainText("reference.md");
  await expect(dialog.getByTestId("skill-body")).toContainText("Group them under");
  await shoot(app, page, "02-skill-install-warning");
  await dialog.getByTestId("skill-install-confirm").click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  const installed = page.getByTestId("skills-installed").locator("[data-skill=release-notes]");
  await expect(installed).toContainText("Installed by you");
  await expect(installed).toContainText(`From ${PUBLIC_SKILL}`);
  // On and off.
  await installed.getByTestId("skill-switch").click();
  await expect(installed).toHaveAttribute("data-enabled", "false");
  await expect(installed).toContainText("Off");
  await shoot(app, page, "03-skills-installed-off");
  await installed.getByTestId("skill-switch").click();
  await expect(installed).toHaveAttribute("data-enabled", "true");

  // ── The gate: a write in an empty project is turned away ──
  await newSessionIn(app, page, empty);
  script(fake, [calls({ name: "write_file", args: { path: "app.py", content: "print('tickets')\n" } }), say("Writing is closed until the architecture is decided, so I stopped: please answer the questions first.")]);
  await send(page, "Start a new project: a ticket shop with a live draw. Choose the stack and build it.");
  await expect(page.getByTestId("session")).toHaveAttribute("data-session", /^[0-9A-HJKMNP-TV-Z]{26}$/, { timeout: 30_000 });
  await settled(page);
  await expect(page.locator("[data-row=notice][data-notice=architecture]").first()).toContainText("Writing is closed until the architecture is decided");
  const card = page.getByTestId("architecture-card");
  await expect(card).toBeVisible({ timeout: 20_000 });
  expect(existsSync(join(empty, "app.py"))).toBe(false);
  await shoot(app, page, "04-architecture-card");

  // ── The questionnaire (seven questions, the seventh from the data file alone) ──
  await card.getByTestId("architecture-start").click();
  const arch = page.getByTestId("architecture-dialog");
  await expect(arch.getByTestId("architecture-question")).toHaveCount(7);
  await expect(arch.locator("[data-question=region]")).toContainText("Where are most of your users?");
  const pick = (id: string, label: string) => arch.locator(`[data-question=${id}]`).getByRole("radio", { name: label, exact: true }).click();
  await pick("owner", "My own product");
  await pick("users", "I want it to grow");
  await pick("money", "Yes");
  await pick("live", "Yes");
  await arch.locator("[data-question=maintainer]").getByTestId("architecture-text").fill("Me alone; I know Python and some JavaScript");
  await arch.locator("[data-question=budget]").getByTestId("architecture-text").fill("About $50 a month; a first version in six weeks");
  await expect(arch.getByTestId("architecture-compare")).toBeDisabled();
  await arch.locator("[data-question=region]").getByTestId("architecture-text").fill("Mostly one country");
  await shoot(app, page, "05-architecture-questions");

  // ── One option alone is turned away; three are accepted ──
  script(fake, [
    proposal([option("Django + Postgres", "One Python service with Postgres.")], "Django + Postgres"),
    proposal(
      [option("Django + Postgres", "One Python service with Postgres, Channels for the live draw."), option("Node + Postgres", "A TypeScript service with Postgres and websockets."), option("Elixir Phoenix + Postgres", "Phoenix with its live channels on the BEAM.")],
      "Django + Postgres",
    ),
    say("- At ten times the users the live draw pushes 20,000 websocket connections through Channels; one server will not hold them, so it needs a separate realtime layer.\n- Money moving twice: a retried payment needs an idempotency key.\n- If the only maintainer knows Python, Phoenix would be hard to maintain.\nThe choice stands if the live draw runs on a separate realtime service."),
  ]);
  await arch.getByTestId("architecture-compare").click();
  await expect(arch.getByTestId("architecture-option")).toHaveCount(3, { timeout: 60_000 });
  await expect(arch.getByTestId("architecture-options")).toContainText("A peak of about 2,000 people at once");
  await expect(page.locator("[data-row=notice][data-notice=architecture]").filter({ hasText: "A comparison was turned away." })).toHaveCount(1);
  await shoot(app, page, "06-architecture-options");

  // ── The challenge pass ──
  await arch.getByTestId("architecture-challenge").click();
  await expect(arch.getByTestId("architecture-challenge-text")).toContainText("At ten times the users", { timeout: 60_000 });
  await expect(arch.getByTestId("architecture-challenge-text")).toContainText("idempotency key");
  await expect(arch.getByTestId("architecture-choice")).toHaveCount(3);
  await shoot(app, page, "07-architecture-challenge");

  // ── The person confirms; docs/DECISIONS.md is in the project; writing opens ──
  await arch.getByTestId("architecture-confirm").click();
  await expect(arch).toHaveCount(0, { timeout: 20_000 });
  await expect(card).toHaveCount(0);
  await expect(page.locator("[data-row=notice][data-notice=architecture]").last()).toContainText("Architecture decided: Django + Postgres. Written to docs/DECISIONS.md; writing is open.");
  const doc = readFileSync(join(empty, "docs", "DECISIONS.md"), "utf8");
  expect(doc).toContain("## Architecture: Django + Postgres");
  expect(doc).toContain("Where are most of your users? **Mostly one country**");
  expect(doc).toContain("It is the person's own product: design for growth, not for a prototype.");
  expect(doc).toMatch(/- \*\*Node \+ Postgres\*\*: not chosen\./);
  expect(doc).toMatch(/- \*\*Elixir Phoenix \+ Postgres\*\*: not chosen\./);
  expect(doc).toContain("idempotency key");
  await shoot(app, page, "08-architecture-decided");
  script(fake, [calls({ name: "write_file", args: { path: "app.py", content: "print('tickets')\n" } }), say("Wrote the first file, app.py, on the decided stack.")]);
  await send(page, "Go on: write the first file.");
  await allowOnce(page);
  await settled(page);
  await expect.poll(() => existsSync(join(empty, "app.py")), { timeout: 30_000 }).toBe(true);
  await page.waitForTimeout(30_000);
  const memSession = await idleMemory();
  const memSessionRoles = memoryByRole();

  // ── The decision on the home page ──
  await page.getByRole("button", { name: "Home of ticket-shop: checks, branch, open work" }).click();
  await expect(page.getByTestId("home-architecture")).toContainText("Architecture: Django + Postgres · docs/DECISIONS.md", { timeout: 20_000 });
  await shoot(app, page, "09-home-architecture");

  // ── Skip, in a second empty project: one click opens writing, and it is recorded ──
  await newSessionIn(app, page, empty2);
  script(fake, [calls({ name: "write_file", args: { path: "notes.md.txt", content: "x\n" } }), say("The architecture decision comes first.")]);
  await send(page, "Start a notes app.");
  await settled(page);
  await expect(page.getByTestId("architecture-card")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("architecture-skip").click();
  await expect(page.getByTestId("architecture-card")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator("[data-row=notice][data-notice=architecture]").last()).toContainText("You skipped the architecture decision");
  script(fake, [calls({ name: "write_file", args: { path: "index.js", content: "console.log('notes')\n" } }), say("Wrote index.js.")]);
  await send(page, "Go on.");
  await allowOnce(page);
  await settled(page);
  await expect.poll(() => existsSync(join(empty2, "index.js")), { timeout: 30_000 }).toBe(true);
  await shoot(app, page, "10-architecture-skipped");

  // ── The loop without a ceiling, as the person sees it: the same failure three times, the card says where it is stuck ──
  const sample = join(root, "sum-lib");
  mkdirSync(join(sample, "src"), { recursive: true });
  mkdirSync(join(sample, "test"));
  writeFileSync(join(sample, "package.json"), JSON.stringify({ name: "sum-lib", private: true, scripts: { test: "node --test" } }, null, 2));
  writeFileSync(join(sample, "src", "sum.js"), "function sum(a, b) {\n  return a + b;\n}\n\nmodule.exports = { sum };\n");
  writeFileSync(join(sample, "test", "sum.test.js"), 'const test = require("node:test");\nconst assert = require("node:assert");\nconst { sum } = require("../src/sum.js");\n\ntest("adds two numbers", () => assert.equal(sum(2, 3), 5));\n');
  await newSessionIn(app, page, sample);
  await expect(page.getByTestId("checks-card")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("checks-confirm").click();
  await expect(page.getByTestId("checks-card")).toHaveCount(0);
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-accept_edits").click();
  const edit = (from: string, to: string) => calls({ name: "edit_file", args: { path: "src/sum.js", old: from, new: to } });
  // SP2: the task's criteria before its first change (the gate refuses a change before them where checks define done).
  script(fake, [calls({ name: "criteria", args: { criteria: [{ text: "sum is simpler and the tests pass", check: "test" }] } }), edit("return a + b;", "return a - b;"), say("Simplified."), edit("module.exports", "// tidy\nmodule.exports"), say("Fixed."), edit("// tidy", "// tidied"), say("Fixed now.")]);
  await send(page, "Simplify sum.");
  const proof = page.getByTestId("proof-card");
  await expect(proof).toHaveAttribute("data-verdict", "failed", { timeout: 120_000 });
  await expect(proof.getByTestId("proof-stuck")).toContainText("Stuck: the checks failed the same way 3 rounds in a row");
  await expect(proof.getByTestId("proof-stuck")).toContainText("Next step:");
  await expect(page.locator("[data-row=notice][data-notice=verify]").last()).toContainText("failed the same way 3 rounds in a row");
  await proof.scrollIntoViewIfNeeded();
  await shoot(app, page, "11-proof-card-stuck");

  recordMetric("p13.memory.idle.no-session.MiB", memIdle);
  recordMetric("p13.memory.idle.one-session.MiB", memSession);
  console.log(`[P13] idle memory: no session ${memIdle} MiB (${memIdleRoles}); one session ${memSession} MiB (${memSessionRoles})`);
});
