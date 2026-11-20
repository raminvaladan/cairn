/**
 * The three tools that belong to the loop itself (brief §5.4, §5.3, §6.3): `task_list`, `ask_user`, `read_output`.
 * They touch nothing outside the session, so the gate allows them in every mode.
 */
import { z } from "zod";
import { defineTool, type TaskItem } from "./tool.js";
import { AskInput } from "./ask.js";

const MAX_ITEMS = 30;

const TaskListInput = z.strictObject({
  items: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64).optional().describe("Keep the id of a step you already have; leave it out for a new step."),
        text: z.string().min(1).max(500).describe("The step, in a few words, in English."),
        state: z.enum(["pending", "in_progress", "completed"]),
      }),
    )
    .max(MAX_ITEMS)
    .describe("The whole list, in order. It replaces the list you had."),
});

export type TaskListResult = { ok: true; items: TaskItem[]; note?: string } | { ok: false; message: string };

/**
 * The rule of brief §6.3, enforced by code (§5.2): while any step is not completed, exactly one is in progress.
 * None in progress while steps are pending: the first pending one is started, and the result says so. More than one:
 * refused, with the names, so the model can send the list again.
 */
export function applyTaskList(items: z.infer<typeof TaskListInput>["items"]): TaskListResult {
  const used = new Set<string>();
  const out: TaskItem[] = items.map((item, i) => {
    let id = item.id ?? String(i + 1);
    while (used.has(id)) id = `${id}-${i + 1}`;
    used.add(id);
    return { id, text: item.text, state: item.state };
  });
  const active = out.filter((t) => t.state === "in_progress");
  if (active.length > 1) {
    return {
      ok: false,
      message: `Exactly one step can be in progress, and this list has ${active.length} (${active.map((t) => `"${t.text}"`).join(", ")}). The list was not changed. Send it again with one step in_progress and the others pending or completed.`,
    };
  }
  const pending = out.find((t) => t.state === "pending");
  if (active.length === 0 && pending) {
    pending.state = "in_progress";
    return { ok: true, items: out, note: `No step was in progress, so Cairn started the first pending one: "${pending.text}".` };
  }
  return { ok: true, items: out };
}

export function renderTaskList(items: readonly TaskItem[]): string {
  if (items.length === 0) return "(empty)";
  return items.map((t, i) => `${t.state === "completed" ? "[x]" : t.state === "in_progress" ? "[>]" : "[ ]"} ${i + 1}. ${t.text}${t.state === "in_progress" ? "  (in progress)" : ""}`).join("\n");
}

export const taskListTool = defineTool({
  name: "task_list",
  description:
    "Write or update your task list: the steps of the work, each pending, in_progress or completed. Send the whole list every time. " +
    "Exactly one step is in_progress while work remains. Use it for any task with more than one step, and update it when a step is done. " +
    "Returns the list as Cairn now holds it.",
  input: TaskListInput,
  kind: "loop",
  origin: "app",
  run(input) {
    const applied = applyTaskList(input.items);
    if (!applied.ok) return Promise.resolve({ kind: "result", ok: false, output: applied.message });
    const text = `Task list saved:\n${renderTaskList(applied.items)}${applied.note ? `\n${applied.note}` : ""}`;
    return Promise.resolve({ kind: "result", ok: true, output: text, taskList: applied.items });
  },
});

export const askUserTool = defineTool({
  name: "ask_user",
  description:
    "Ask the person to decide something only they can decide. Look in the project first: Cairn refuses a question its files answer, and answers one the person already answered. " +
    "Send a card: a short title and 1 to 4 questions, each one sentence with 2 to 4 options, each option with one line of what happens if picked; name the option you recommend and why, and say whether the choice can be undone. " +
    "A choice that can be undone may become an assumption you go on with. Cairn tells you whether to wait or which step to work on meanwhile; the answer reaches you as a message.",
  input: AskInput,
  kind: "loop",
  origin: "app",
  run(input) {
    // The loop answers ask_user itself (Q1: the gates, the assumption card, the card); this is only for a bare registry.
    const q = input.questions[0]!;
    return Promise.resolve({ kind: "question", question: q.question, options: q.options.map((o) => o.label) });
  },
});

/** The most characters `read_output` returns at once. */
export const READ_OUTPUT_MAX = 12_000;

export const readOutputTool = defineTool({
  name: "read_output",
  description:
    "Read more of an earlier tool result that Cairn trimmed or dropped from your context. Give the call id shown in the notice, " +
    `and the character offset to start from. Returns up to ${READ_OUTPUT_MAX} characters and says how many remain.`,
  input: z.strictObject({
    callId: z.string().min(1).max(64),
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().max(READ_OUTPUT_MAX).optional(),
  }),
  kind: "loop",
  origin: "app",
  run(input, ctx) {
    const stored = ctx.storedOutput(input.callId);
    if (stored === undefined) {
      return Promise.resolve({ kind: "result", ok: false, output: `There is no recorded output for call "${input.callId}" in this session.` });
    }
    const from = Math.min(input.offset ?? 0, stored.length);
    const to = Math.min(stored.length, from + (input.limit ?? READ_OUTPUT_MAX));
    const rest = stored.length - to;
    const header = `Characters ${from}–${to} of ${stored.length} of call ${input.callId}'s output:`;
    const footer = rest > 0 ? `\n[${rest} more characters: call read_output with callId "${input.callId}" and offset ${to}.]` : "\n[End of the output.]";
    return Promise.resolve({ kind: "result", ok: true, output: `${header}\n${stored.slice(from, to)}${footer}` });
  },
});

/** The loop's own tools, always present. */
export const LOOP_TOOLS = [taskListTool, askUserTool, readOutputTool];
