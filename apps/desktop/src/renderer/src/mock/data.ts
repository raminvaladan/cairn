/**
 * Example data for the component gallery only (its review surface since P2). Since P7 the frame shows real sessions
 * and imports nothing from here. Neutral examples only (house rule): invented projects, no one's real files or names.
 */
import type { StepState } from "../ui/controls";

/** A session's state as the mock frame shows it; each has its own words, and the mark moves for it (D-P2b-10). */
export type SessionState = "thinking" | "running" | "waiting" | "reconnecting" | "done" | "failed";

export interface MockSession {
  id: string;
  title: string;
  when: string;
  state?: SessionState;
  pinned?: boolean;
  /** A session with no messages yet: shows the empty state. */
  empty?: boolean;
}
export interface MockEnvironment {
  id: string;
  name: string;
  runsIn: string;
  folders: string[];
  sessions: MockSession[];
}

export const ENVIRONMENTS: MockEnvironment[] = [
  {
    id: "env-notes",
    name: "notes-app",
    runsIn: "This computer",
    folders: ["~/projects/notes-app"],
    sessions: [
      { id: "s1", title: "Add offline sync to the editor", when: "now", state: "running", pinned: true },
      { id: "s2", title: "Fix the date picker in settings", when: "2h", state: "done" },
      { id: "s3", title: "صفحهٔ راهنما به فارسی", when: "yesterday", state: "done" },
      { id: "s4", title: "Upgrade Vite and check the build", when: "Mon", state: "waiting" },
    ],
  },
  {
    id: "env-api",
    name: "billing-api",
    runsIn: "This computer",
    folders: ["~/projects/billing-api", "~/projects/shared-types"],
    sessions: [
      { id: "s5", title: "Write tests for invoice rounding", when: "3h", state: "done", pinned: true },
      { id: "s6", title: "Explain the retry queue", when: "now", state: "thinking" },
      { id: "s8", title: "Migrate the invoice table", when: "Wed", state: "failed" },
    ],
  },
  {
    id: "env-site",
    name: "docs-site",
    runsIn: "This computer",
    folders: ["~/projects/docs-site"],
    sessions: [
      { id: "s9", title: "New session", when: "now", empty: true },
      { id: "s7", title: "Broken links in the guides", when: "now", state: "reconnecting" },
    ],
  },
];

export interface MockModel {
  id: string;
  name: string;
  group: "Auto" | "Mine" | "Cairn" | "Community";
  tier: string;
  price: string;
  context: string;
  marks: ("tools" | "vision" | "search")[];
  /** 0..1 of a quota used, where one applies. */
  quota?: number;
}

/** Brief §6.4: Auto first, then the user's keys, the subscription, the donated pool. Example names only. */
export const MODELS: MockModel[] = [
  { id: "auto", name: "Auto", group: "Auto", tier: "Picks by task and budget", price: "", context: "", marks: [] },
  { id: "m-large", name: "Example Large", group: "Mine", tier: "Tier 1", price: "$3 / $15", context: "200k", marks: ["tools", "vision"] },
  { id: "m-fast", name: "Example Fast", group: "Mine", tier: "Tier 2", price: "$0.25 / $1.25", context: "128k", marks: ["tools"] },
  { id: "c-pro", name: "Cairn Pro", group: "Cairn", tier: "Tier 1", price: "Included", context: "1M", marks: ["tools", "vision", "search"], quota: 0.42 },
  { id: "c-lite", name: "Cairn Lite", group: "Cairn", tier: "Tier 3", price: "Included", context: "128k", marks: ["tools"], quota: 0.08 },
  { id: "x-open", name: "Open Model 70B", group: "Community", tier: "Tier 3", price: "Free", context: "64k", marks: ["tools"], quota: 0.9 },
];

export const MODES = [
  { id: "ask", label: "Ask first", hint: "Asks before every change and command" },
  { id: "edit", label: "Edit files", hint: "Edits files, asks before commands" },
  { id: "auto", label: "Autopilot", hint: "Works on its own inside the guards" },
  { id: "plan", label: "Plan only", hint: "Reads and plans; changes nothing" },
];

export const CONTEXT_ITEMS = [
  { id: "c1", kind: "File", label: "src/editor/sync.ts", share: 0.082, pinned: true },
  { id: "c2", kind: "File", label: "src/editor/store.ts", share: 0.041, pinned: false },
  { id: "c3", kind: "Lesson", label: "IndexedDB writes in one transaction", share: 0.006, pinned: false },
  { id: "c4", kind: "Skill", label: "Writing tests", share: 0.012, pinned: false },
  { id: "c5", kind: "File", label: "package.json", share: 0.004, pinned: false },
];

export const TASKS: { title: string; state: StepState; elapsed?: string }[] = [
  { title: "Read the editor's store and sync code", state: "done", elapsed: "18 s" },
  { title: "Queue edits made while offline", state: "done", elapsed: "1 min 12 s" },
  { title: "Replay the queue when the connection returns", state: "running", elapsed: "42 s" },
  { title: "Tests for a dropped connection mid-sync", state: "waiting" },
  { title: "Run the whole suite", state: "waiting" },
];

export const SAMPLE_DIFF = `diff --git a/src/editor/sync.ts b/src/editor/sync.ts
--- a/src/editor/sync.ts
+++ b/src/editor/sync.ts
@@ -12,9 +12,14 @@ export class SyncQueue {
   private pending: Edit[] = [];
-  private online = true;
+  private online = navigator.onLine;

   push(edit: Edit) {
-    this.send(edit);
+    if (!this.online) {
+      this.pending.push(edit);
+      return;
+    }
+    void this.send(edit);
   }

   async flush() {
@@ -40,6 +45,7 @@ export class SyncQueue {
     for (const edit of this.pending.splice(0)) {
       await this.send(edit);
     }
+    this.emit("flushed");
   }
 }
`;

export const SAMPLE_DIFF_2 = `--- a/src/editor/store.ts
+++ b/src/editor/store.ts
@@ -3,4 +3,5 @@ import { SyncQueue } from "./sync";
 export const queue = new SyncQueue();
-window.addEventListener("online", () => queue.flush());
+window.addEventListener("online", () => void queue.flush());
+window.addEventListener("offline", () => queue.pause());
`;

export const OUTPUT_LINES = [
  "$ pnpm test src/editor",
  "",
  " RUN  v5.1.0 ~/projects/notes-app",
  "",
  " ✓ src/editor/sync.test.ts (6 tests) 41ms",
  " ✓ src/editor/store.test.ts (3 tests) 12ms",
  "",
  " Test Files  2 passed (2)",
  "      Tests  9 passed (9)",
  "   Duration  1.18s",
];

/** The Persian content test page (brief §6.6, §12 P2): mixed Persian, Latin, inline code, lists, tables, code. */
export const PERSIAN_SAMPLE = `## همگام‌سازی آفلاین

React یک کتابخانه برای ساختن رابط کاربری است و این پروژه با React 19 و Vite 8 ساخته شده. وقتی اتصال قطع می‌شود، ویرایش‌ها در صف \`SyncQueue\` می‌مانند و پس از وصل شدن دوباره فرستاده می‌شوند.

برای اجرای تست‌ها دستور \`pnpm test src/editor\` را بزنید. اگر از C++ یا C# هم استفاده می‌کنید، تنظیمات Use system proxy را روشن نگه دارید.

### مراحل

1. فایل \`src/editor/sync.ts\` را باز کنید.
2. متد \`push()\` را طوری تغییر دهید که در حالت آفلاین ویرایش را در صف بگذارد.
3. تست‌های Vitest را اجرا کنید؛ باید ۹ تست سبز شوند.

- نسخهٔ Node: 24.22
- حجم صف تا ۱٬۰۰۰ ویرایش
- زمان انتظار پیش از تلاش دوباره: 250 میلی‌ثانیه

| مرحله | وضعیت | زمان |
|---|---|---|
| خواندن کد | انجام شد | ۱۸ ثانیه |
| صف آفلاین | انجام شد | 1 min 12 s |
| ارسال دوباره | در حال انجام | ۴۲ ثانیه |

> نکته: کاراکترهای عربی مثل «كتاب» و «علي» به شکل فارسی «کتاب» و «علی» نمایش داده می‌شوند، اما کد کپی‌شده دست نمی‌خورد.

\`\`\`ts
// Code blocks stay left-to-right, and their letters are never changed: 'كتاب' stays as written.
export function retryDelay(attempt: number): number {
  return Math.min(250 * 2 ** attempt, 10_000);
}
\`\`\`

The same page also holds an English paragraph, so the two directions sit side by side: each block decides its own.
`;

export const ENGLISH_SAMPLE = `The queue now keeps edits made while offline and sends them when the connection returns. Two files changed:

- \`src/editor/sync.ts\`: \`push()\` queues instead of sending when offline.
- \`src/editor/store.ts\`: listens for \`offline\` too.

Next I will write tests for a connection that drops **mid-sync**.`;

/** One transcript row. */
export type TranscriptEvent =
  | { kind: "user"; id: string; text: string }
  | { kind: "assistant"; id: string; text: string }
  | { kind: "step"; id: string; title: string; detail: string; state: StepState; duration: string; output?: string | undefined };

const TOOL_STEPS: [string, string][] = [
  ["Read file", "src/editor/sync.ts"],
  ["Search", "“onLine” in src/"],
  ["Edit file", "src/editor/sync.ts"],
  ["Run command", "pnpm test src/editor"],
  ["Read file", "src/editor/store.ts"],
  ["List folder", "src/editor/"],
];

const PROSE = [
  "I'll start by reading how the editor stores edits, then queue them while offline.",
  "The store writes every edit straight to the server; there is no queue yet.",
  ENGLISH_SAMPLE,
  "ویرایش‌ها حالا در صف می‌مانند و پس از وصل شدن دوباره ارسال می‌شوند. فایل `sync.ts` تغییر کرد.",
  "The tests pass. One more case to cover: the connection drops while the queue is being sent.",
];

/** A deterministic transcript of `n` events: users ask, the model answers, tool steps in between. */
export function makeTranscript(n: number): TranscriptEvent[] {
  const events: TranscriptEvent[] = [];
  for (let i = 0; i < n; i++) {
    const r = i % 9;
    if (r === 0) events.push({ kind: "user", id: `e${i}`, text: i % 18 === 0 ? "Add offline sync to the editor, with tests." : "حالا تست قطع اتصال وسط ارسال را هم بنویس." });
    else if (r === 4 || r === 8) events.push({ kind: "assistant", id: `e${i}`, text: PROSE[i % PROSE.length]! });
    else {
      const [title, detail] = TOOL_STEPS[i % TOOL_STEPS.length]!;
      events.push({
        kind: "step",
        id: `e${i}`,
        title,
        detail,
        state: i === n - 2 ? "running" : i % 23 === 0 ? "failed" : "done",
        duration: `${(((i * 37) % 900) / 100 + 0.2).toFixed(1)} s`,
        output: title === "Run command" ? OUTPUT_LINES.join("\n") : undefined,
      });
    }
  }
  return events;
}
