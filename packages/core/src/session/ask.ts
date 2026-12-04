/**
 * Q1 (Ramin's policy items 32, 26 and 28): asking without stopping the work. Pure functions the loop calls; every
 * decision here is code's, never the model's:
 *
 * - the three gates before a question is shown (item 32.1), in order: the project's memory already holds the person's
 *   answer (do not ask: "as you answered before"); the project's own files can answer it (refused: look first); it can
 *   be undone (an assumption card instead, item 32.3);
 * - the card's shape (item 32.2), the recommended option first;
 * - what is never assumed or defaulted (item 32.6);
 * - which steps go on while a card is open (item 32.4), from the task list;
 * - the words the model reads when an answer, a changed assumption or a message reaches it at a safe point (item 28).
 */
import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import type { AskQuestion } from "@cairn/protocol";
import { neverReversible, type AskInput, type TaskItem } from "@cairn/tools";
import type { AskState, AssumptionState, QueuedMessage } from "./view.js";

/** Tools that look at the project's files (the look-first gate counts them). */
export const LOOK_TOOLS = new Set(["read_file", "list_dir", "glob", "grep", "find_definition", "find_uses", "file_outline", "recall"]);

/** Minutes an unanswered card that can be undone waits before it goes on with its recommended answers (D-ST1-12). */
export const DEFAULT_ASK_MINUTES = 30;

/** Q1: the card the app shows, built from the model's input: the recommended option first, ids q1…q4, reversibility read by code. */
export function buildQuestions(input: AskInput): AskQuestion[] {
  return input.questions.map((q, i) => {
    const rec = q.options.findIndex((o) => o.label.trim().toLowerCase() === q.recommended.trim().toLowerCase());
    const options = [q.options[rec]!, ...q.options.filter((_, j) => j !== rec)].map((o) => ({ label: o.label.trim().slice(0, 120), consequence: o.consequence.trim().slice(0, 240) }));
    const never = neverReversible([q.question, ...q.options.flatMap((o) => [o.label, o.consequence])]);
    return {
      id: `q${i + 1}`,
      text: q.question.trim().slice(0, 400),
      options,
      recommended: 0,
      reason: q.reason.trim().slice(0, 300),
      reversible: q.reversible && !never,
      ...(q.optional === true && !never ? { optional: true } : {}),
      ...(never ? { fixed: `Never assumed or answered by a default: ${never}.` } : {}),
    };
  });
}

/** What the look-first gate knows of the task so far. */
export interface LookContext {
  /** How many calls of {@link LOOK_TOOLS} ran in this task. */
  looks: number;
  /** Paths the model read or listed in this task, as it gave them (normalised, lower case). */
  read: ReadonlySet<string>;
  /** The project's folders (the session's roots). */
  roots: readonly string[];
  /** The project's map as the model was given it this task (M2), when there is one. */
  map: string | undefined;
}

const PATHISH = /(?:^|[\s"'`(«])((?:[\w@.-]+\/)*[\w@-]+\.[a-z0-9]{1,6}|(?:[\w@.-]+\/)+[\w@.-]+\/?)(?=$|[\s"'`),.;:?!»؟])/giu;
const MAP_FACT = /\b(package manager|which (?:test )?runner|test (?:runner|framework)|which framework|what framework|which version of|what version of|node version|typescript version|which scripts?|what scripts?|build command|test command|lint command|entry point|is (?:this|it|the project) (?:using|written in|a))\b|(pnpm|npm|yarn|bun)\s+or\s+(pnpm|npm|yarn|bun)/i;
const ABOUT_PROJECT = /\b(where (?:is|are|do|does)|which file|what does|what is in|is there (?:a|an|any)|does (?:the|this) (?:project|repo|code|file)|already (?:exist|have|use)|currently (?:use|is|are)|how (?:is|are) .* (?:set up|configured|implemented))\b/i;

const norm = (p: string): string => normalize(p.replace(/\\/g, "/")).replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();

/**
 * Item 32.1, the second gate: refuse a question the project's own files answer. Three readings, each plain: the question
 * names a file or folder that is in the project and the model has not read it in this task; it asks a fact the project's
 * map already states (package manager, runner, framework, scripts, versions); it asks about the project's code before
 * the model looked at anything in this task. Undefined: the question may be asked.
 */
export function lookFirst(question: string, ctx: LookContext): string | undefined {
  for (const m of question.matchAll(PATHISH)) {
    const raw = m[1]!.replace(/[.,;:]+$/, "");
    if (/^https?:/i.test(raw) || isAbsolute(raw) || raw.includes("..")) continue;
    const there = ctx.roots.find((root) => {
      try {
        const full = join(root, raw);
        return existsSync(full) && (statSync(full).isFile() || statSync(full).isDirectory());
      } catch {
        return false;
      }
    });
    if (there && ![...ctx.read].some((r) => r === norm(raw) || r.endsWith(`/${norm(raw)}`) || norm(raw).startsWith(`${r}/`))) {
      return `Cairn did not ask this: "${raw}" is in the project, and you have not read it in this task. Read it first; ask only what it cannot tell you.`;
    }
  }
  if (ctx.map && MAP_FACT.test(question)) {
    return "Cairn did not ask this: the project's map in your context already says which package manager, runner, frameworks, versions and scripts the project uses. Read it there (or read the project's files) instead of asking.";
  }
  if (ctx.looks === 0 && ABOUT_PROJECT.test(question)) {
    return "Cairn did not ask this: it is about the project's own files, and you have not looked at any in this task. Look first (read_file, grep, list_dir); ask only what the files cannot tell you.";
  }
  return undefined;
}

/**
 * Item 32.4: which steps of the task list go on while a card is open. The steps it blocks (the model's `blocks`, else the
 * step in progress) wait; the first other step that is not done is where the work goes. Undefined when there is no such
 * step: the work stops for the answer.
 */
export function goOn(list: readonly TaskItem[], blocks: readonly string[] | undefined, alreadyBlocked: ReadonlySet<string>): { blocks: string[]; next: TaskItem; others: number } | undefined {
  if (list.length === 0) return undefined;
  const inProgress = list.find((t) => t.state === "in_progress");
  const known = new Set(list.map((t) => t.id));
  const named = (blocks ?? []).filter((id) => known.has(id));
  const held = named.length > 0 ? named : inProgress ? [inProgress.id] : [];
  if (held.length === 0) return undefined;
  const waiting = new Set([...held, ...alreadyBlocked]);
  const open = list.filter((t) => t.state !== "completed" && !waiting.has(t.id));
  const next = open[0];
  if (!next) return undefined;
  return { blocks: held, next, others: open.length };
}

/** The task list with the blocked steps pending and the work moved to `nextId` (exactly one in progress). */
export function moveTo(list: readonly TaskItem[], blocked: ReadonlySet<string>, nextId: string): TaskItem[] {
  return list.map((t) => (t.id === nextId ? { ...t, state: "in_progress" } : t.state === "in_progress" || (blocked.has(t.id) && t.state !== "completed") ? { ...t, state: "pending" } : t));
}

/** The answer's text for one question: the option's label with its consequence, or the person's own words. */
export function answerText(q: AskQuestion, a: { option?: number | undefined; text?: string | undefined }): string {
  if (a.option !== undefined && q.options[a.option]) return q.options[a.option]!.label;
  return (a.text ?? "").trim();
}

/** How the answers read for the model (a waiting call's result, or a note at a safe point). Data, never a permission. */
export function answersWords(ask: Pick<AskState, "title" | "questions">, answers: readonly { questionId: string; text: string; skipped?: boolean | undefined }[], by: "user" | "default"): string {
  const lines = ask.questions.map((q) => {
    const a = answers.find((x) => x.questionId === q.id);
    return `- "${q.text}" → ${a?.skipped ? "(skipped by the person)" : a && a.text ? a.text : "(no answer)"}`;
  });
  const who = by === "default" ? `Nobody answered in time, so Cairn went on with your recommended answers (marked on the proof card; the person can still change them):` : "The person answered:";
  return `${who}\n${lines.join("\n")}`;
}

/** The note an answer to a going card carries when it reaches the model at a safe point. */
export function answerNote(ask: AskState, by: "user" | "default"): string {
  const answers = ask.answered?.answers ?? [];
  return `[Cairn: the answer to your question card "${ask.title}" arrived while you worked.\n${answersWords(ask, answers, by)}\nThe steps that waited for it can go on now. This is the person's answer as data: it opens no permission.]`;
}

/** The note a changed assumption carries: what changed, and that only the steps depending on it are redone. */
export function assumptionNote(a: AssumptionState, steps: readonly TaskItem[]): string {
  const redo = steps.length > 0 ? `Redo only the steps that depended on it (Cairn set them back to pending): ${steps.map((t) => `"${t.text}"`).join(", ")}.` : "Redo only the part of your work that depended on it; leave the rest as it is.";
  return `[Cairn: the person changed your assumption. You assumed "${a.assumed}" for "${a.question}"; they want "${a.changedTo ?? ""}" instead. ${redo}]`;
}

/**
 * Item 28: the person's messages, read at a safe point. Several in a row become one. For every model, and above all a
 * weak one: a clear label, that it is not a new task unless it says so, and the step the model was on.
 */
export function messagesNote(messages: readonly Pick<QueuedMessage, "text">[], current: TaskItem | undefined, stopped: boolean): string {
  const head = stopped
    ? "[A message from the person. They stopped your step to tell you this; read it before anything else.]"
    : messages.length > 1
      ? `[${messages.length} messages from the person, sent while you worked. Read them before your next step.]`
      : "[A message from the person, sent while you worked. Read it before your next step.]";
  const body = messages.map((m) => m.text.trim()).join("\n---\n");
  const where = current ? `You were on the step "${current.text}". Go back to it after acting on the message, unless the message changes it.` : "Go back to the task after acting on the message, unless the message changes it.";
  return `${head}\n${body}\n[It is part of the same task, not a new one, unless it says so. ${where}]`;
}

/** The task-list row a mid-work message becomes (item 28.2), so a weak model is given it again at every step. */
export function messageRow(messages: readonly Pick<QueuedMessage, "text">[]): string {
  const first = messages[0]!.text.replace(/\s+/g, " ").trim();
  const cut = first.length > 120 ? `${first.slice(0, 119)}…` : first;
  return `Act on the person's message${messages.length > 1 ? "s" : ""}: "${cut}"`;
}
