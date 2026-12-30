/**
 * P7 proofs on the packaged app (brief §12 P7): one scripted session driven through the real window, core, tools,
 * permission engine and backup store, with every model reply from the scripted fake provider on 7313 (no network, no
 * real key). An edit with its exact diff, a command with its output, a permission question answered, a destructive
 * command shown as refused, a rewind that restores the file's bytes, and a model switch that keeps the conversation.
 * Then every new surface is captured in both themes for review (artifacts/p7/).
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test, type Page } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { bounded, closeApp, expectNoCairnProcesses, launch, type CairnApp, type Launched } from "./app.js";
import { FAKE_KEY, ORIGINAL, addFakeAccount as addAccount, answerFolderDialog, calls, makeProject, revealInTranscript, say, script as load, type Turn } from "./live.js";
import { recordMetric } from "./metrics.js";

const OUT = "artifacts/p7";
const sha = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

const fake = new FakeProvider({ script: {} });
let current: Launched | undefined;
let project: string;
let externalFolder: string | undefined;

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
  if (externalFolder) rmSync(externalFolder, { recursive: true, force: true });
  externalFolder = undefined;
  await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
});

const script = (turns: Turn[]): void => load(fake, turns);

test("composer saves reasoning independently for models without reasoning metadata", async () => {
  project = makeProject();
  current = await launch();
  const { page } = current;
  await addFakeAccount(page);
  const effort = page.getByRole("combobox", { name: "Reasoning effort" });
  const choose = async (key: string) => {
    await page.getByTestId("model-picker").click();
    await page.getByTestId(`model-option-${key}`).click();
    await expect(page.getByTestId("model-picker")).toContainText(key);
  };
  await choose("fake-model");
  await expect(effort).toBeEnabled();
  await expect(effort).toHaveAccessibleDescription(/does not currently support/);
  await effort.selectOption("high");
  await expect(page.getByText("Saved only", { exact: true })).toBeVisible();
  await choose("fake-other");
  await expect(effort).toHaveValue("default");
  await effort.selectOption("low");
  await choose("fake-model");
  await expect(effort).toHaveValue("high");
  await effort.selectOption("default");
  await expect(page.getByText("Saved only", { exact: true })).toHaveCount(0);
});

test("composer displays the provider context window and marks the one-million fallback", async () => {
  project = makeProject();
  current = await launch();
  const { page } = current;
  await addFakeAccount(page);
  await page.getByTestId("model-picker").click();
  await page.getByTestId("model-option-fake-model").click();
  const meter = page.getByTestId("context-meter");
  await expect(meter).toContainText("0 / ≈1M");
  await expect(meter).toHaveAttribute("title", /Estimated capacity/);

  fake.load({
    dialect: "router",
    acceptKeys: [FAKE_KEY],
    models: [{ id: "fake-model", listing: { context_length: 123_456 } }, { id: "fake-other" }],
  });
  await page.evaluate(async () => {
    const accounts = await window.cairn.providers.list();
    if (!accounts.ok || !accounts.accounts[0]) throw new Error("Missing test provider account.");
    const reply = await window.cairn.providers.test(accounts.accounts[0].id);
    if (!reply.ok || !reply.report.ok) throw new Error("Could not refresh model metadata.");
    window.dispatchEvent(new Event("focus"));
  });
  await expect(meter).toHaveAttribute("title", "0 of 123,456 context tokens");
  await expect(meter).not.toContainText("≈");
});

test("read-only external folder permission offers once, session and deny in the packaged app", async () => {
  test.setTimeout(120_000);
  project = makeProject();
  externalFolder = mkdtempSync(join(tmpdir(), "cairn-e2e-readonly-"));
  const file = join(externalFolder, "review.txt");
  writeFileSync(file, "synthetic review contents\n");
  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page);
  await answerFolderDialog(app, project);
  script([
    calls({ name: "request_folder_access", args: { path: file, reason: "Read the explicitly requested review file", mode: "read" } }),
    calls({ name: "read_file", args: { path: file } }),
    say("Read the requested review file.", true),
  ]);
  await page.getByTestId("empty-action").click();
  await page.locator("#composer").fill(`Please read "${file}"`);
  await page.getByTestId("send-button").click();
  const question = page.getByTestId("permission-question");
  await expect(question).toBeVisible({ timeout: 30_000 });
  await expect(question.getByRole("button", { name: "Deny" })).toBeVisible();
  await expect(question.getByRole("button", { name: "Allow once" })).toBeVisible();
  await expect(question.getByRole("button", { name: "Allow for this session" })).toBeVisible();
  await question.getByRole("button", { name: "Allow for this session" }).click();
  const readRow = page.locator('[data-row="tool"][data-tool="read_file"]');
  await expect(readRow).toHaveAttribute("data-state", "done", { timeout: 30_000 });
  const readDisclosure = readRow.locator("details");
  if (await readDisclosure.count()) await readDisclosure.locator("summary").click();
  await expect(readRow).toContainText("synthetic review contents", { timeout: 30_000 });
});
const addFakeAccount = (page: Page): Promise<void> => addAccount(page, fake);

async function setTheme(app: CairnApp, page: Page, theme: "light" | "dark"): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t;
  }, theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
  await expect.poll(() => page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(theme === "dark");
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

async function settle(page: Page, ms = 450): Promise<void> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(ms);
}

function firstTurn(file: string): Turn[] {
  return [
    calls(
      { name: "task_list", args: { items: [{ text: "Change b to 20", state: "in_progress" }, { text: "Run the tests", state: "pending" }] } },
      { name: "edit_file", args: { path: file, old: "export const b = 2;", new: "export const b = 20;" } },
    ),
    calls(
      { name: "task_list", args: { items: [{ text: "Change b to 20", state: "completed" }, { text: "Run the tests", state: "in_progress" }] } },
      { name: "run_command", args: { command: "echo tests-passed" } },
    ),
    calls({ name: "run_command", args: { command: "rm -rf /" } }),
    say("Done: **b** is now 20 and the tests pass. The clean-up command was refused, so nothing else was touched.", true),
  ];
}

test("a scripted session in the packaged app: edit and diff, command and output, permission, refusal, rewind, model switch", async () => {
  test.setTimeout(240_000);
  project = makeProject();
  const file = join(project, "src", "values.ts");
  const before = sha(readFileSync(file));
  current = await launch();
  const { app, page } = current;
  const t: Record<string, number> = {};
  const started = Date.now();

  await addFakeAccount(page);
  await answerFolderDialog(app, project);
  script(firstTurn(file));

  // Open a single folder: its default environment is made by the core on the first message.
  await page.getByTestId("empty-action").click();
  await expect(page.getByTestId("folder-picker")).toContainText(project.split(/[\\/]/).at(-1)!);
  await expect(page.getByTestId("mode-picker")).toContainText("Manual");
  await page.locator("#composer").fill("Change b to 20 and run the tests");
  await page.getByTestId("send-button").click();
  t["sent"] = Date.now() - started;

  // The permission question for the edit, in plain words with the diff and a risk colour.
  const ask = page.getByTestId("permission-question");
  await expect(ask).toBeVisible({ timeout: 30_000 });
  await expect(ask).toHaveAttribute("data-risk", "medium");
  await expect(ask).toContainText("Cairn wants to change");
  await expect(ask).toContainText("+ export const b = 20;");
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "waiting");
  await expect(page.getByTestId("task-strip")).toContainText("Change b to 20");
  await ask.getByRole("button", { name: "Allow once" }).click();

  // The command asks too (Manual): always allow it here.
  const cmd = page.getByTestId("permission-question");
  await expect(cmd).toBeVisible({ timeout: 30_000 });
  await expect(cmd).toContainText("echo tests-passed");
  await cmd.getByRole("button", { name: "Always allow here" }).click();

  // The destructive command is refused by the guard, in words, without a question.
  await expect(page.getByTestId("refusal")).toContainText("destructive", { timeout: 30_000 });
  await expect(page.locator('[data-row=tool][data-state=refused]')).toContainText("rm -rf /");

  // The reply streams in; the turn ends Done.
  await expect(page.locator("[data-row=assistant]").last()).toContainText("tests pass", { timeout: 30_000 });
  await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 15_000 });
  t["turnDone"] = Date.now() - started;
  expect(readFileSync(file, "utf8")).toContain("export const b = 20;");
  await expect(page.getByTestId("task-strip")).toContainText("1 of 2");

  // The edit's exact diff, from the backup store and the file.
  const edit = page.locator("[data-row=tool][data-tool=edit_file]");
  await expect(edit).toHaveAttribute("data-state", "done");
  await edit.getByRole("button", { name: /Edit file/ }).click();
  await expect(edit.getByTestId("step-diff")).toContainText("export const b = 20;");
  await expect(edit.getByTestId("step-diff")).toContainText("export const b = 2;");
  await expect(page.getByTestId("permission-answered").first()).toContainText("Allowed by you, once.");

  // The command's output.
  const run = page.locator("[data-row=tool][data-tool=run_command][data-state=done]");
  await run.getByRole("button", { name: /Run command/ }).click();
  await expect(run.getByTestId("step-output")).toContainText("tests-passed");
  await expect(run).toContainText("Exit code");

  // Rewind to just after the first message: the file's bytes are back exactly.
  const userRow = page.locator("[data-row=user]").first();
  await userRow.hover();
  await userRow.getByRole("button", { name: /Rewind files/ }).click();
  await expect(page.getByTestId("rewind-dialog")).toContainText("values.ts");
  await page.getByTestId("rewind-confirm").click();
  // SP2: the reply says "the tests pass" and this session runs no test check, so its proof card now keeps that claim
  // apart from what Cairn saw ("Said and seen"), three lines taller. With the transcript scrolled to its top by the
  // hover above, the rewind's notice at the end is past the rows the virtualised list keeps mounted (as SP1 found for
  // the switch's notice below): it is revealed first; what is asserted is unchanged.
  const rewound = page.locator("[data-row=notice][data-notice=rewind]");
  await revealInTranscript(page, rewound, 15_000);
  await expect(rewound).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => sha(readFileSync(file))).toBe(before);

  // Switch the model: the conversation is kept, and the other model gets it.
  script([say("I changed b from 2 to 20, ran the tests, and you rewound the file afterwards.")]);
  await page.getByTestId("model-picker").click();
  await expect(page.getByTestId("picker-group-cairn")).toBeVisible();
  await expect(page.getByTestId("picker-group-community")).toBeVisible();
  await page.getByTestId("model-option-fake-other").click();
  // SP1: the rewind's hover scrolled the transcript to its top, and the switch's notice is added at its end. The command
  // row is one line taller since SP1 (Cairn's measured time), so the end is past the rows the virtualised list keeps
  // mounted (S1's p9 fix, D-B1-13): the notice is revealed first; what is asserted is unchanged.
  const switched = page.locator("[data-row=notice][data-notice=model]");
  await revealInTranscript(page, switched, 15_000);
  await expect(switched).toContainText("fake-other", { timeout: 15_000 });
  await expect(page.getByTestId("model-picker")).toContainText("fake-other");
  await page.locator("#composer").fill("What did you change?");
  await page.getByTestId("send-button").click();
  await expect(page.locator("[data-row=assistant]").last()).toContainText("you rewound the file", { timeout: 30_000 });
  const last = JSON.parse(fake.requests.at(-1)!.body) as { model: string; messages: unknown[] };
  expect(last.model).toBe("fake-other");
  const sent = JSON.stringify(last.messages);
  expect(sent).toContain("Change b to 20 and run the tests");
  expect(sent).toContain("rewound the project's files");

  // Entering Bypass says what it switches off; the mode then shows Bypass.
  await page.getByTestId("mode-picker").click();
  await page.getByTestId("mode-option-bypass").click();
  const bypass = page.getByTestId("bypass-dialog");
  await expect(bypass).toBeVisible();
  await expect(bypass.getByTestId("bypass-off")).toContainText("Questions before commands");
  await expect(bypass.getByTestId("bypass-on")).toContainText("Wiping a whole disk or a drive root is always refused");
  await bypass.getByRole("button", { name: "Switch to Bypass" }).click();
  await expect(page.getByTestId("mode-picker")).toContainText("Bypass");
  await expect(page.locator("[data-row=notice][data-notice=mode]")).toContainText("Bypass");

  // The sidebar lists the session under the folder's own environment; pin it and find it by search.
  const row = page.getByTestId("session-row").first();
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "Session actions" }).click();
  await page.getByRole("menuitem", { name: "Pin" }).click();
  await expect(page.getByTestId("pinned-list")).toContainText("Change b to 20");
  await page.getByTestId("session-search").fill("nothing-matches-this");
  await expect(page.getByTestId("session-list")).toContainText("No session matches");
  await page.getByTestId("session-search").fill("");

  t["total"] = Date.now() - started;
  recordMetric("p7-session", t);
});

test("screenshots of every new surface, in both themes", async () => {
  test.setTimeout(300_000);
  project = makeProject();
  const file = join(project, "src", "values.ts");
  current = await launch();
  const { app, page } = current;
  await addFakeAccount(page);
  await answerFolderDialog(app, project);
  const shots: string[] = [];

  for (const theme of ["light", "dark"] as const) {
    await setTheme(app, page, theme);
    await page.getByRole("button", { name: "New session", exact: true }).click();
    await settle(page);
    shots.push(await capture(app, `${theme}-01-new-session-empty.png`));
    // B1 (NARSIS: this pass lost the typed text twice, cause not found; PROGRESS B1 "session.spec.ts:196"): what the
    // view, the focus and the composer hold around the fill, printed, and the text checked at once, so a next failure
    // says where the text went instead of timing out on a disabled Send 60 s later.
    const probe = () => page.evaluate(() => ({ t: Math.round(performance.now()), session: document.querySelector("[data-testid=session]")?.getAttribute("data-session"), empty: document.querySelector("[data-testid=empty-action]") !== null, composers: document.querySelectorAll("#composer").length, value: (document.querySelector("#composer") as HTMLTextAreaElement | null)?.value ?? null, focus: document.activeElement?.id || document.activeElement?.tagName }));
    const trace: unknown[] = [await probe()];
    await page.getByTestId("empty-action").click();
    trace.push(await probe());
    await page.locator("#composer").fill("Change b to 20 and run the tests");
    trace.push(await probe());
    for (let k = 0; k < 6; k++) {
      await page.waitForTimeout(100);
      trace.push(await probe());
    }
    console.log(`[b1-trace] ${theme} ${JSON.stringify(trace)}`);
    await expect(page.locator("#composer"), JSON.stringify(trace)).toHaveValue("Change b to 20 and run the tests", { timeout: 2000 });
    await settle(page);
    shots.push(await capture(app, `${theme}-02-folder-opened.png`));

    script([
      ...firstTurn(file).slice(0, 3),
      calls({ name: "read_file", args: { path: join(project, ".env") } }),
      say("Done: **b** is now 20 and the tests pass. The clean-up command was refused, so nothing else was touched.", true),
    ]);
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("permission-question")).toBeVisible({ timeout: 30_000 });
    await settle(page);
    shots.push(await capture(app, `${theme}-03-permission-edit.png`));
    await page.getByTestId("permission-question").getByRole("button", { name: "Allow once" }).click();
    await expect(page.getByTestId("permission-question")).toContainText("echo", { timeout: 30_000 });
    await settle(page);
    shots.push(await capture(app, `${theme}-04-permission-command.png`));
    await page.getByTestId("permission-question").getByRole("button", { name: "Allow once" }).click();
    await expect(page.getByTestId("credentials-question")).toBeVisible({ timeout: 30_000 });
    await settle(page);
    shots.push(await capture(app, `${theme}-05-credentials-question-and-refusal.png`));
    await page.getByTestId("credentials-question").getByRole("button", { name: "Don't read it" }).click();
    await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });

    // Open the edit (its diff) and the command (its output).
    await page.locator("[data-row=tool][data-tool=edit_file]").getByRole("button", { name: /Edit file/ }).click();
    await page.locator("[data-row=tool][data-tool=run_command][data-state=done]").getByRole("button", { name: /Run command/ }).click();
    await page.getByRole("button", { name: /^Tasks/ }).click();
    await settle(page, 700);
    shots.push(await capture(app, `${theme}-06-timeline-diff-output-tasks.png`));

    await page.getByTestId("model-picker").click();
    await settle(page);
    shots.push(await capture(app, `${theme}-07-model-picker.png`));
    await page.keyboard.press("Escape");
    await page.getByTestId("mode-picker").click();
    await settle(page);
    shots.push(await capture(app, `${theme}-08-mode-picker.png`));
    await page.getByTestId("mode-option-bypass").click();
    await settle(page);
    shots.push(await capture(app, `${theme}-09-bypass-dialog.png`));
    await page.getByTestId("bypass-dialog").getByRole("button", { name: /^Keep/ }).click();

    await page.getByTestId("context-meter").click();
    await settle(page);
    shots.push(await capture(app, `${theme}-10-context-panel.png`));
    await page.getByRole("tab", { name: "Changes" }).click();
    await settle(page, 700);
    shots.push(await capture(app, `${theme}-11-changes-panel.png`));
    await page.getByRole("tab", { name: "Output" }).click();
    await settle(page);
    shots.push(await capture(app, `${theme}-12-output-panel.png`));
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("panel")).toHaveCount(0);

    await page.locator("#composer").fill("Now add a test for c");
    await settle(page);
    shots.push(await capture(app, `${theme}-13-forecast.png`));
    await page.locator("#composer").fill("");

    const userRow = page.locator("[data-row=user]").first();
    await userRow.hover();
    await userRow.getByRole("button", { name: /Rewind files/ }).click();
    await settle(page);
    shots.push(await capture(app, `${theme}-14-rewind-dialog.png`));
    await page.getByTestId("rewind-confirm").click();
    // M1: the memory row made this transcript taller than the window, and the hover above scrolled it to the first
    // message, so the newest row is below the fold (the virtualised list mounts what is near the view): go to the end.
    await expect(page.getByText(/^Rewound \d+ files? to that point\.$/)).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("transcript").evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.locator("[data-row=notice][data-notice=rewind]").last()).toBeVisible({ timeout: 15_000 });
    // Leave the file as it started for the next theme's run.
    writeFileSync(file, ORIGINAL);

    // Streaming, caught mid-reply: no layout jump while it streams is checked by the next test's measurement.
    // Slow enough (about 4 s) that the streaming row is on screen long enough to be caught under load.
    script([{ reply: { kind: "text", text: "Here is a longer reply that streams in small pieces so the screen can be caught while the words arrive one after another, steadily, and the view follows them down without a jump." }, chunkChars: 4, delivery: { eventDelayMs: 80 } }]);
    await page.locator("#composer").fill("Explain what you did");
    await page.getByTestId("send-button").click();
    await expect(page.locator("[data-row=assistant][data-streaming]")).toBeVisible({ timeout: 30_000 });
    shots.push(await capture(app, `${theme}-15-streaming.png`));
    await expect(page.getByTestId("session-status")).toHaveAttribute("data-state", "done", { timeout: 30_000 });
    await page.getByTestId("session-search").fill("b to 20");
    await settle(page);
    shots.push(await capture(app, `${theme}-16-sidebar-search.png`));
    await page.getByTestId("session-search").fill("");
  }
  recordMetric("p7-screenshots", shots);
});
