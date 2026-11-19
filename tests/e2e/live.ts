/**
 * Helpers for e2e tests that drive real sessions (P7): the scripted fake provider as an account of the app, the system
 * folder dialog answered by the test, a small project folder, and a real session log written straight into a data
 * directory (the 5,000-event transcript, the frame's reviews) through `@cairn/db`, exactly as the core writes one.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { openAndMigrate, ulid } from "@cairn/db";
import type { NewEvent } from "@cairn/protocol";
import type { FakeProvider, FakeScriptInput } from "@cairn/providers/fake";
import type { CairnApp } from "./app.js";

/** An obvious placeholder: the fake accepts it, nothing real ever sees it. */
export const FAKE_KEY = "PLACEHOLDER-p7-e2e-key-not-real";
export type Turn = NonNullable<FakeScriptInput["turns"]>[number];

let n = 0;
export const calls = (...list: { name: string; args: unknown }[]): Turn => ({
  reply: { kind: "tool_calls", calls: list.map((c) => ({ name: c.name, arguments: JSON.stringify(c.args), id: `call_${++n}` })) },
});
export const say = (text: string, slow = false): Turn => ({ reply: { kind: "text", text }, ...(slow ? { chunkChars: 6, delivery: { eventDelayMs: 25 } } : {}) });
/** SP2: the task's acceptance criteria, set before the first change where checks define done (one tied to a check). */
export const contract = (text = "The project's tests pass after the change", check: "test" | "typecheck" | "lint" | "build" = "test"): Turn => calls({ name: "criteria", args: { criteria: [{ text, check }] } });

export function script(fake: FakeProvider, turns: Turn[]): void {
  fake.load({ acceptKeys: [FAKE_KEY], models: [{ id: "fake-model" }, { id: "fake-other" }], turns });
}

/** Adds the fake as a provider account through the window's own bridge (the key crosses once, as in the app). */
export async function addFakeAccount(page: Page, fake: FakeProvider): Promise<void> {
  // Discovery lists the fake's models, so they must be loaded before the key is added.
  script(fake, []);
  const accountId = await page.evaluate(
    async (a) => {
      const r = await window.cairn.providers.add({ provider: "custom", format: "openai", label: "Fake provider", baseUrl: a.url, apiKey: a.key });
      if (!r.ok || !r.outcome.ok) throw new Error(JSON.stringify(r));
      const id = r.outcome.account.id;
      const set = await window.cairn.providers.setModels(id, ["fake-model", "fake-other"]);
      if (!set.ok) throw new Error(set.error);
      return id;
    },
    { url: fake.baseUrl, key: FAKE_KEY },
  );
  expect(accountId).toBeTruthy();
  // The picker reads the accounts again when the window gets the focus.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByTestId("model-picker").click();
  await expect(page.getByTestId("model-option-fake-model")).toBeVisible();
  await page.keyboard.press("Escape");
}

/** The system folder dialog, answered by the test (main calls it through the module at call time). */
export async function answerFolderDialog(app: CairnApp, folder: string): Promise<void> {
  await app.evaluate((electron, dir) => {
    const dialog = (electron as unknown as { dialog: { showOpenDialog: unknown } }).dialog;
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [dir] });
  }, folder);
}

/**
 * Brings a transcript row into view, wherever it is (S1). The transcript is virtualised: a row more than 600 px
 * outside the view is not in the page at all, and while a session runs the view stays pinned to its end, so a row
 * that came early (a lesson, a notice) can leave the page before an `expect(...).toBeVisible()` poll sees it. This
 * walks the transcript from its top, one view at a time, until the row is there, and scrolls it into view. Use it
 * once the session has settled: scrolling away from the end unpins the view.
 */
export async function revealInTranscript(page: Page, row: Locator, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await page.getByTestId("transcript").evaluate((el) => {
      el.scrollTop = 0;
    });
    for (;;) {
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      if ((await row.count()) > 0) {
        await row.first().scrollIntoViewIfNeeded();
        return;
      }
      const atEnd = await page.getByTestId("transcript").evaluate((el) => {
        const before = el.scrollTop;
        el.scrollTop = before + el.clientHeight * 0.8;
        return el.scrollTop === before;
      });
      if (atEnd) break;
    }
    if (Date.now() > deadline) throw new Error(`no transcript row matches ${row.toString()} after ${timeoutMs} ms, from top to end`);
    await page.waitForTimeout(500);
  }
}

export const ORIGINAL ="export const a = 1;\nexport const b = 2;\nexport const c = 3;\n";

export function makeProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-e2e-data-project-"));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "values.ts"), ORIGINAL);
  writeFileSync(join(dir, ".env"), "API_TOKEN=placeholder-not-a-real-token\n");
  return dir;
}

const PROSE = [
  "I'll start by reading how the editor stores edits, then queue them while offline.",
  "The store writes every edit straight to the server; there is no queue yet.",
  "The queue now keeps edits made while offline and sends them when the connection returns. Two files changed:\n\n- `src/editor/sync.ts`: `push()` queues instead of sending when offline.\n- `src/editor/store.ts`: listens for `offline` too.",
  "ویرایش‌ها حالا در صف می‌مانند و پس از وصل شدن دوباره ارسال می‌شوند. فایل `sync.ts` تغییر کرد.",
  "The tests pass. One more case to cover: the connection drops while the queue is being sent.",
];
const TOOLS: [string, Record<string, unknown>][] = [
  ["read_file", { path: "src/editor/sync.ts" }],
  ["grep", { pattern: "onLine" }],
  ["run_command", { command: "pnpm test src/editor" }],
  ["list_dir", { path: "src/editor" }],
];
const OUTPUT = " RUN  v5.1.0\n\n ✓ src/editor/sync.test.ts (6 tests) 41ms\n ✓ src/editor/store.test.ts (3 tests) 12ms\n\n Test Files  2 passed (2)\n      Tests  9 passed (9)\n";

/**
 * Writes one finished session of exactly `events` events into `dataDir`'s database, with the shapes the core writes:
 * turns, user messages, model replies (English and Persian), tool calls with their results and output. Returns its id.
 */
export function seedSession(dataDir: string, opts: { events: number; title?: string; folder?: string }): { sessionId: string; rows: number } {
  const opened = openAndMigrate(join(dataDir, "cairn.db"));
  try {
    const folder = opts.folder ?? join(dataDir, "seeded-project");
    mkdirSync(folder, { recursive: true });
    const { repos } = opened;
    const env = repos.environments.create({ name: "notes-app" });
    repos.environments.addFolder({ environmentId: env.id, path: folder });
    const title = opts.title ?? "Add offline sync to the editor";
    const session = repos.sessions.create({ title, mode: "manual", modelId: "seeded-model-not-configured", environmentId: env.id });
    const out: NewEvent[] = [{ type: "session.created", payload: { environmentId: env.id, folders: [folder], title, mode: "manual", modelId: "seeded-model-not-configured" } }];
    let rows = 0;
    let i = 0;
    // One turn: started, message, (call, started, result) × 2, a reply, ended = 10 events, 4 rows.
    while (out.length + 10 <= opts.events - 1) {
      const turnId = ulid();
      out.push({ type: "turn.started", turnId, payload: { trigger: "user" } });
      out.push({ type: "message.user", turnId, payload: { text: i % 2 === 0 ? "Add offline sync to the editor, with tests." : "حالا تست قطع اتصال وسط ارسال را هم بنویس.", attachments: [], lang: i % 2 === 0 ? "en" : "fa" } });
      for (let k = 0; k < 2; k++) {
        const [tool, input] = TOOLS[(i * 2 + k) % TOOLS.length]!;
        const callId = `call_${i}_${k}`;
        const stepId = ulid();
        out.push({ type: "tool.call.requested", turnId, stepId, payload: { callId, tool, input, modelId: "seeded-model-not-configured" } });
        out.push({ type: "tool.started", turnId, stepId, payload: { callId } });
        out.push({ type: "tool.result", turnId, stepId, payload: { callId, ok: true, output: tool === "run_command" ? `Exit code 0.\n${OUTPUT}` : `export class SyncQueue {\n  private pending: Edit[] = [];\n}\n`, durationMs: 40 + ((i * 37) % 900), ...(tool === "run_command" ? { exitCode: 0 } : {}) } });
      }
      const messageId = ulid();
      out.push({ type: "message.model.completed", turnId, stepId: messageId, payload: { messageId, modelId: "seeded-model-not-configured", stopReason: "end_turn", content: [{ type: "text", text: PROSE[i % PROSE.length]! }] } });
      out.push({ type: "turn.ended", turnId, payload: { reason: "stop", steps: 3 } });
      rows += 4;
      i++;
    }
    // Pad to the exact count with user messages in a last open-and-closed turn.
    const turnId = ulid();
    out.push({ type: "turn.started", turnId, payload: { trigger: "user" } });
    while (out.length < opts.events - 1) {
      out.push({ type: "message.user", turnId, payload: { text: `A note ${out.length}.`, attachments: [], lang: "en" } });
      rows++;
    }
    out.push({ type: "turn.ended", turnId, payload: { reason: "stop", steps: 0 } });
    for (let at = 0; at < out.length; at += 500) opened.events.appendMany(session.id, out.slice(at, at + 500));
    return { sessionId: session.id, rows };
  } finally {
    opened.db.close();
  }
}

/** A fresh data directory with one seeded session (the frame's reviews need a session open). */
export function seededDataDir(events = 120): { dataDir: string; sessionId: string; rows: number } {
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-data-"));
  return { dataDir, ...seedSession(dataDir, { events }) };
}
