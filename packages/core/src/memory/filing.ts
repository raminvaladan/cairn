/**
 * The filing step (M1 part 2): at the end of every task, code (never the model's discretion) reads the events written
 * since the last filing and proposes what belongs in memory. Pure: events in, candidates out; the service decides
 * duplicates, contradictions, tombstones and the secret scan.
 *
 * The signals detected by code, each named in `how`:
 *  1. **a correction** — a message the person typed after a model reply that opens with or says "no", "not like that",
 *     "wrong", "don't", "stop", "undo", "I said" (and the Persian «نه», «اشتباه», «نکن», «گفتم», «این‌طوری نه»); one that
 *     opens with "actually" or "instead" only with a negation or a reference to what the model did; also an answer to
 *     `ask_user` that says so. Filed in the project; in the person layer only when worded as a general rule ("always",
 *     "never", "from now on", «همیشه», «هرگز» …) and naming nothing of the project, or when the same correction was
 *     filed in two different projects (the service's promotion);
 *  2. **a refused permission with words** — `permission.answered` deny whose `words` say more than "no";
 *  3. **a reverted change** — `file.reverted` (a file or hunk put back) and `rewind.applied`;
 *  4. **a line comment** — `comment.added` on a change (the person correcting that line);
 *  5. **a preference** — "always", "never", "from now on", "I prefer", "by default" («همیشه», «هرگز», «از این به بعد»);
 *  6. **a decision with its reason** — "let's use / we'll go with / I decided … because / since / so that" («چون»), and
 *     `architecture.decided` (the P13 gate's confirmed choice);
 *  7. **a forbidden thing** — "don't / never touch, edit, delete, run, install …" («دست نزن», «پاک نکن»). Said inside the
 *     task's own request (the message that opens a task, before any model reply in it), it is that task's instruction
 *     (B1, D-B1-07): kept with the task's record in the history layer only, unless it is worded as a general rule or
 *     names the project as a whole ("in this project", "this repo", «در این پروژه»);
 *  8. **where a thing is** — "X is in / lives in / is under <path>";
 *  9. **a command that failed, then a related one that worked** (`run_command` results, same program or same words);
 * 10. **a lesson rated** — `lesson.rated` (helped / did not help) with that lesson's rule from `lesson.applied`;
 * 11. **the task itself** — one history memory per task the person sent: its words, the files changed, how it ended;
 * 12. **a model's proposal** — a successful `remember` call, filed only through these same rules.
 *
 * Where the words came from decides the layer: only what the person typed or did may enter the person layer; a
 * command's error text is `tool`, a lesson's rule `mcp`, a model's proposal `model` unless the person's own words carry
 * it, and those enter the project layer marked so (M1 part 6). Nothing from a file's or a web page's text is read here
 * at all: tool results are only looked at for a command's exit and its first error line.
 */
import type { MemoryLayer, MemoryLink, MemoryOrigin, MemoryType, StoredEvent } from "@cairn/protocol";
import { commandsIn, cut, firstSentence, overlap, packagesIn, pathsIn, terms } from "./text.js";

export interface Candidate {
  layer: MemoryLayer;
  type: MemoryType;
  origin: MemoryOrigin;
  fact: string;
  detail?: string;
  links: MemoryLink[];
  how: string;
  sourceEventId: string;
  strength: number;
  /** M2: a lasting project note the model proposed: kept as proposed, used only once the person approves it. */
  proposed?: boolean;
}

export interface FilingInput {
  /** The whole session's log (the window is cut from it). */
  events: readonly StoredEvent[];
  /** Events after this seq are the window (the previous `memory.filed`'s seq, or -1). */
  afterSeq: number;
}

export interface FilingResult {
  candidates: Candidate[];
  /** A correction happened in this window (for weakening what was shown just before it). */
  corrected: boolean;
  /** The seq of the window's first correction (memories shown before it in this window are weakened too). */
  correctedAtSeq: number | undefined;
  /** What the corrections said: only a shown memory that shares a word or a file with them is weakened. */
  correctionText: string;
}

const CORRECTION_START = /^\s*(?:no\b|nope\b|nah\b|not like that|not that\b|that'?s (?:wrong|not (?:right|it|what))|wrong\b|don'?t\b|do not\b|stop\b|undo\b|revert\b|i said\b|i told you\b|i asked\b|please don'?t\b|you (?:shouldn'?t|should not)\b)|^\s*(?:نه(?:[\s،,.!]|$)|اینطوری نه|این‌طوری نه|این طوری نه|اشتباه|نکن|گفتم|بهت گفتم|نباید)/i;
const CORRECTION_ANY = /\b(?:not like that|that'?s (?:wrong|not what i)|i (?:said|told you|asked for|meant)|you (?:shouldn'?t have|should not have|didn'?t|did not|ignored)|wrong (?:file|way|place|approach|command|folder))\b|(?:اشتباه کردی|این‌طوری نه|اینطوری نه|گفته بودم)/i;
/**
 * A general rule: words that make what the person said true beyond this task. Only text worded so may enter the person
 * layer from one message (a correction or a preference); anything else said about the work is about this project.
 */
const GENERAL = /\b(?:always|never|from now on|i prefer|i'?d prefer|i'?d rather|please always|please never|by default|every time|in (?:all|every) projects?|whatever the project)\b|(?:همیشه|هرگز|هیچ‌?وقت|از این به بعد|ترجیح می‌?دهم|ترجیحم|در همه‌?ی? پروژه‌?ها)/i;
const PREFERENCE = GENERAL;
/**
 * "Actually, …" and "Instead, …" open a new request as often as a correction: they count only with a negation or a
 * reference to what the model did ("Actually, that's not what I meant", "Instead of your change, …").
 */
const SOFT_START = /^\s*(?:actually|instead)\b/i;
const SOFT_NEGATION = /\b(?:not|never|no|don'?t|do not|didn'?t|did not|wasn'?t|isn'?t|shouldn'?t|wrong|undo|revert)\b|(?:^|\s)(?:نه|نکن|نباید|اشتباه)(?:\s|$|[،,.!])/i;
const MODEL_REF = /\byou(?:'ve| have)? (?:did|wrote|made|changed|added|removed|used|put|broke|forgot|missed|ignored|picked|chose)\b|\b(?:your|that|this) (?:change|edit|version|code|approach|fix|answer)\b|(?:کردی|نوشتی|ساختی|گذاشتی|عوض کردی|اضافه کردی|حذف کردی)/i;
const DECISION = /\b(?:let'?s (?:use|go with|keep|stick with|switch to|pick)|we(?:'ll| will| should)? (?:use|go with|keep|stick with|switch to)|(?:i|we) (?:have )?(?:decided|chose|choose|picked|settled on)|(?:the )?decision is|go with|stick with)\b|(?:تصمیم گرفت|استفاده می‌?کنیم|استفاده کنیم|انتخاب کرد)/i;
const REASON = /\b(?:because|since|so that|as it|given that|due to|the reason is)\b|(?:چون|زیرا|به خاطر|به‌خاطر|به این دلیل)/i;
const FORBIDDEN = /\b(?:don'?t|do not|never|must not|mustn'?t|please don'?t)\s+(?:ever\s+)?(?:touch|edit|change|modify|delete|remove|rename|commit|push|run|use|install|upgrade|downgrade|add|format|reformat)\b|(?:دست نزن|تغییر نده|پاک نکن|حذف نکن|اجرا نکن|نصب نکن|کامیت نکن)/i;
const LOCATION = /\b(?:is|are|lives?|live|lies|sits?|kept|stored|goes)\s+(?:in|under|at|inside)\s+[`'"]?[\w./\\@-]*[/\\.][\w./\\@-]*/i;
/** B1: words that make an instruction about the whole project rather than one task ("in this project", "this repo"). */
const PROJECT_WHOLE = /\b(?:(?:in|for|across|throughout|anywhere in|everywhere in) (?:this|the whole|the entire) (?:project|repo|repository|codebase)|this (?:project|repo|repository|codebase)(?:'s)?|project-wide|repo-wide)\b|(?:در این پروژه|در کل پروژه|توی این پروژه|این پروژه|این ریپو|کل پروژه)/i;
const PROJECT_WORDS = /\b(?:this (?:project|repo|repository|codebase|app|folder)|in here|here we|for this one)\b|(?:این پروژه|اینجا|این ریپو)/i;

/** The sentences of a message (a long message is a task, so only its first few sentences are read for signals). */
function sentences(text: string): string[] {
  return text
    .replace(/\r/g, "")
    .split(/(?<=[.!?؟])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3)
    .slice(0, 12);
}

/** The layer of what the person typed: the project when it names a file of it or says "this project", else the person. */
function personOrProject(text: string): MemoryLayer {
  return pathsIn(text).length > 0 || PROJECT_WORDS.test(text) ? "project" : "person";
}

/**
 * The layer of a correction (or a refusal's words, or a model's proposal in the person's words): the person only when
 * it is worded as a general rule and names nothing of this project; otherwise this project (a task's correction, "No,
 * make the button blue", is about this work, not about how the person works everywhere).
 */
export function correctionLayer(text: string): MemoryLayer {
  return GENERAL.test(text) ? personOrProject(text) : "project";
}

/** Whether a message the person typed after a model reply is a correction (signal 1). */
export function isCorrection(text: string): boolean {
  const whole = text.trim();
  if (CORRECTION_START.test(whole) || CORRECTION_ANY.test(whole.slice(0, 400))) return true;
  return SOFT_START.test(whole) && (SOFT_NEGATION.test(whole.slice(0, 400)) || MODEL_REF.test(whole.slice(0, 400)));
}

function linksOf(text: string): MemoryLink[] {
  return [
    ...pathsIn(text).map((value) => ({ kind: "file" as const, value })),
    ...packagesIn(text).map((value) => ({ kind: "package" as const, value })),
    ...commandsIn(text).map((value) => ({ kind: "command" as const, value })),
  ].slice(0, 16);
}

/**
 * B1 (D-B1-07): whether a thing said not to do, inside the task's own request, is a standing rule: worded as a general
 * rule (M1's GENERAL words) or naming the project as a whole. Otherwise it belongs to that task only.
 */
export function standsBeyondTheTask(sentence: string): boolean {
  return GENERAL.test(sentence) || PROJECT_WHOLE.test(sentence);
}

/**
 * The signals in one piece of text the person typed. At most three memories from one message. `opening`: the message
 * opens a task (no model reply yet in that task); an instruction in it that is the task's own goes to `taskOnly`, to be
 * kept with the task's record in the history layer, never filed in the project or person layer.
 */
export function personSignals(text: string, o: { afterModel: boolean; eventId: string; how?: string; opening?: boolean; taskOnly?: string[] }): Candidate[] {
  const out: Candidate[] = [];
  const whole = text.trim();
  if (!whole) return out;
  const add = (c: Omit<Candidate, "origin" | "sourceEventId" | "links"> & { links?: MemoryLink[] }) =>
    out.push({ origin: "person", sourceEventId: o.eventId, links: c.links ?? linksOf(c.fact + " " + (c.detail ?? "")), ...c });
  // A correction: the message as a whole, from its start (the person's words are the memory).
  if (o.afterModel && isCorrection(whole)) {
    const fact = cut(whole.split(/\n/)[0]!, 240);
    // A general rule about how the person works: the person layer, strength 3 (as a preference). A task's correction:
    // this project only, strength 2 (it is about this work, and it fades sooner).
    const layer = correctionLayer(fact);
    add({ layer, type: "correction", fact, how: o.how ?? (layer === "person" ? "a correction you typed after the model's reply, worded as a general rule" : "a correction you typed after the model's reply"), strength: layer === "person" ? 3 : 2 });
    return out;
  }
  for (const s of sentences(whole)) {
    if (out.length >= 3) break;
    if (FORBIDDEN.test(s)) {
      if (o.opening && !standsBeyondTheTask(s)) o.taskOnly?.push(cut(s, 240));
      else add({ layer: "project", type: "forbidden", fact: cut(s, 240), how: "something you said not to do", strength: 3 });
    }
    else if (DECISION.test(s) && (REASON.test(s) || /decided|decision|تصمیم/i.test(s))) {
      const at = s.search(REASON);
      add({ layer: "project", type: "decision", fact: cut(s, 240), ...(at > 0 ? { detail: `Reason: ${cut(s.slice(at), 400)}` } : {}), how: "a decision you stated, with its reason", strength: 3 });
    } else if (PREFERENCE.test(s)) add({ layer: personOrProject(s), type: "preference", fact: cut(s, 240), how: "a preference you stated", strength: 3 });
    else if (LOCATION.test(s) && pathsIn(s).length > 0) add({ layer: "project", type: "location", fact: cut(s, 240), how: "where you said a thing is", strength: 2 });
  }
  return out;
}

const firstErrorLine = (output: string): string =>
  cut(
    output
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => /error|failed|not found|cannot|can't|unknown|missing|denied|ERR!/i.test(l)) ??
      output.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ??
      "",
    160,
  );

const program = (c: string) => c.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
const related = (a: string, b: string) => {
  const x = a.trim().split(/\s+/);
  const y = b.trim().split(/\s+/);
  return program(a) === program(b) || (x.length > 1 && y.length > 1 && x.slice(1).join(" ") === y.slice(1).join(" ")) || overlap(a, b) >= 0.5;
};

export function fileWindow(input: FilingInput): FilingResult {
  const { events, afterSeq } = input;
  const window = events.filter((e) => e.seq > afterSeq);
  const candidates: Candidate[] = [];
  let corrected = false;
  let correctedAtSeq: number | undefined;
  const said: string[] = [];
  const correction = (seq: number, text: string) => {
    corrected = true;
    correctedAtSeq ??= seq;
    said.push(text);
  };
  const calls = new Map<string, { tool: string; input: unknown }>();
  for (const e of events) if (e.type === "tool.call.requested") calls.set(e.payload.callId, { tool: e.payload.tool, input: e.payload.input });
  const lessons = new Map<string, { title: string; rule: string; page?: string; trust?: string }>();
  for (const e of events) if (e.type === "lesson.applied") lessons.set(e.payload.lessonNumber, { title: e.payload.title ?? "", rule: e.payload.rule ?? "", ...(e.payload.page ? { page: e.payload.page } : {}), ...(e.payload.trust ? { trust: e.payload.trust } : {}) });
  const personText: string[] = [];
  for (const e of events) if (e.type === "message.user" && (e.payload.source === undefined || e.payload.source === "queue")) personText.push(e.payload.text);

  let modelSpoke = events.some((e) => e.seq <= afterSeq && e.type === "message.model.completed");
  const commandResults: { seq: number; command: string; ok: boolean; output: string; eventId: string }[] = [];
  const turns = new Map<string, { text: string; eventId: string; files: Set<string>; ended?: string; taskOnly: string[] }>();
  let turnOf: string | null = null;

  for (const e of window) {
    switch (e.type) {
      case "message.model.completed":
        modelSpoke = true;
        break;
      case "turn.started":
        turnOf = e.turnId;
        break;
      case "message.user": {
        const typed = e.payload.source === undefined || e.payload.source === "queue";
        if (!typed) break;
        const t = e.turnId ?? turnOf;
        // B1: the message that opens a task: the first the person typed in its turn (every send, and a queued message
        // when it is sent, opens a turn of its own). A correction typed after a model reply keeps M1's rule: it is
        // checked first in personSignals and returns before any instruction is read.
        const opening = t ? !turns.has(t) : !modelSpoke;
        const taskOnly: string[] = [];
        const found = personSignals(e.payload.text, { afterModel: modelSpoke, eventId: e.id, opening, taskOnly });
        if (found.some((c) => c.type === "correction")) correction(e.seq, e.payload.text.slice(0, 2000));
        candidates.push(...found);
        if (t && !turns.has(t)) turns.set(t, { text: e.payload.text, eventId: e.id, files: new Set(), taskOnly });
        break;
      }
      case "question.answered":
        if (e.payload.by === "user" && e.payload.text.trim().length > 3) {
          const call = calls.get(e.payload.callId);
          if (call?.tool !== "ask_user") break;
          const found = personSignals(e.payload.text, { afterModel: true, eventId: e.id, how: "a correction in your answer to the model's question" });
          if (found.some((c) => c.type === "correction")) correction(e.seq, e.payload.text.slice(0, 2000));
          candidates.push(...found);
        }
        break;
      case "permission.answered": {
        const words = e.payload.words?.trim();
        if (e.payload.decision !== "deny" || e.payload.by !== "user" || !words || words.length < 4) break;
        const call = calls.get(e.payload.callId);
        const command = typeof (call?.input as { command?: unknown } | undefined)?.command === "string" ? ((call!.input as { command: string }).command) : undefined;
        const path = typeof (call?.input as { path?: unknown } | undefined)?.path === "string" ? ((call!.input as { path: string }).path) : undefined;
        const what = command ? `\`${cut(command, 160)}\`` : path ? `${call!.tool} on ${path}` : (call?.tool ?? "a tool call");
        const fact = cut(words, 240);
        // The person layer only for a general rule that is not about the refused call itself ("Never delete dist" when
        // refusing `rm -rf dist` is about this project's folder).
        const layer = path || (command && overlap(fact, command) > 0) ? "project" : correctionLayer(fact);
        candidates.push({ layer, type: FORBIDDEN.test(fact) ? "forbidden" : "correction", origin: "person", fact, detail: `You refused ${what} with these words.`, links: [...linksOf(fact), ...(path ? [{ kind: "file" as const, value: path }] : []), ...(command ? [{ kind: "command" as const, value: cut(command, 400) }] : [])].slice(0, 16), how: "a refused permission, with your words", sourceEventId: e.id, strength: 3 });
        correction(e.seq, `${words} ${command ?? path ?? ""}`);
        break;
      }
      case "file.reverted":
        candidates.push({ layer: "project", type: "correction", origin: "person", fact: `You put ${e.payload.path} back after Cairn changed it${e.payload.scope === "hunk" ? " (one part of it)" : ""}.`, links: [{ kind: "file", value: e.payload.path }], how: "a change you reverted", sourceEventId: e.id, strength: 2 });
        correction(e.seq, e.payload.path);
        break;
      case "rewind.applied":
        if (e.payload.restored.length > 0) {
          const paths = e.payload.restored.map((r) => r.path).slice(0, 6);
          candidates.push({ layer: "project", type: "correction", origin: "person", fact: `You rewound the session, undoing the changes to ${paths.join(", ")}.`, links: paths.map((value) => ({ kind: "file" as const, value })), how: "a rewind you made", sourceEventId: e.id, strength: 1.5 });
          correction(e.seq, paths.join(" "));
        }
        break;
      case "comment.added":
        candidates.push({ layer: "project", type: "correction", origin: "person", fact: cut(e.payload.text, 240), detail: `Your comment on ${e.payload.path}, line ${e.payload.line}: "${cut(e.payload.excerpt, 200)}"`, links: [{ kind: "file" as const, value: e.payload.path }, ...linksOf(e.payload.text)].slice(0, 16), how: "a comment you made on a line of a change", sourceEventId: e.id, strength: 2.5 });
        correction(e.seq, `${e.payload.text} ${e.payload.path}`);
        break;
      case "architecture.decided":
        if (e.payload.outcome === "decided" && e.payload.chosen) {
          candidates.push({ layer: "project", type: "decision", origin: "person", fact: `Architecture chosen: ${cut(e.payload.chosen, 200)}.`, ...(e.payload.path ? { detail: `The decision and its reasons are written in ${e.payload.path}.` } : {}), links: e.payload.path ? [{ kind: "file", value: e.payload.path }] : [], how: "the architecture you confirmed", sourceEventId: e.id, strength: 3 });
        }
        break;
      case "lesson.rated": {
        const l = lessons.get(e.payload.lessonNumber);
        if (!l || !e.payload.helped) break;
        const applicationTurnId = e.payload.applicationTurnId ?? e.turnId;
        if (!applicationTurnId) break;
        const applied = events.find((x) => x.type === "lesson.applied" && x.payload.lessonNumber === e.payload.lessonNumber && x.turnId === applicationTurnId && x.seq < e.seq);
        const proof = [...events].reverse().find((x) => x.type === "proof.card" && x.turnId === applicationTurnId && x.seq < e.seq);
        const validated = proof?.type === "proof.card" && proof.payload.verdict === "done"
          ? proof.payload.checks.find((check) => typeof check.result === "object" && check.result.ok && check.result.failed === 0 && check.exitCode === 0)
          : undefined;
        // A recollection/rating cannot claim success by itself: admit only when Cairn's durable proof card records a green check.
        if (!applied || !proof || !validated || typeof validated.result !== "object") break;
        const taskEvent = events.find((x) => x.type === "message.user" && x.turnId === applicationTurnId && (x.payload.source === undefined || x.payload.source === "queue"));
        const task = taskEvent?.type === "message.user" ? taskEvent.payload.text : turns.get(applicationTurnId)?.text ?? "task context unavailable";
        const fact = `Validated UpFork lesson ${e.payload.lessonNumber}: ${cut(l.rule || l.title, 200)}`;
        const detail = `Context: ${cut(firstSentence(task, 240), 240)}. Action/outcome: lesson was applied and the user rated it helpful; Cairn recorded a completed check. Validation: ${cut(validated.command ?? validated.kind, 180)}, exit ${validated.exitCode}, ${validated.result.passed} passed, ${validated.result.failed} failed. Source: lesson ${e.payload.lessonNumber} (${cut(l.title, 120)}), ${cut(l.page ?? "UpFork lesson record", 180)}, trust ${l.trust ?? "published"}. Evidence event IDs: applied ${applied.id}, proof ${proof.id}, rating ${e.id}.`;
        candidates.push({ layer: "project", type: "lesson", origin: "mcp", fact, detail, links: [], how: "a sourced UpFork lesson retained after a green recorded check", sourceEventId: applied.id, strength: 2 });
        break;
      }
      case "tool.result": {
        const call = calls.get(e.payload.callId);
        if (call?.tool === "run_command") {
          const command = (call.input as { command?: unknown } | undefined)?.command;
          if (typeof command === "string" && e.payload.code !== "denied" && e.payload.code !== "cancelled") commandResults.push({ seq: e.seq, command, ok: e.payload.ok && (e.payload.exitCode ?? 0) === 0, output: e.payload.output, eventId: e.id });
        }
        if (call?.tool === "remember" && e.payload.ok) {
          const input = call.input as { fact?: unknown; kind?: unknown; why?: unknown; note?: unknown } | undefined;
          if (typeof input?.fact !== "string") break;
          const fact = cut(input.fact, 240);
          // M2 (item 24, part 3): a lasting project note the model proposes is always the project's and always waits for
          // the person's approval, whoever's words it carries: a file's or a page's text never becomes a note by itself.
          if (input.note === true) {
            const type: MemoryType = input.kind === "decision" ? "note_decision" : input.kind === "forbidden" ? "note_forbidden" : "note_reason";
            candidates.push({ layer: "project", type, origin: "model", fact, ...(typeof input.why === "string" ? { detail: cut(input.why, 400) } : {}), links: linksOf(fact), how: "the model proposed it as a lasting project note; it waits for you to approve it", sourceEventId: e.id, strength: 3, proposed: true });
            break;
          }
          const kind = (["preference", "decision", "forbidden", "command", "location", "note"] as const).find((k) => k === input.kind) ?? "note";
          // The person layer only when the person's own words carry it: most of its words are in what they typed here.
          const words = terms(fact);
          const typed = new Set(terms(personText.join(" ")));
          const carried = words.length > 0 && words.filter((w) => typed.has(w)).length / words.length >= 0.7;
          const layer: MemoryLayer = carried && kind !== "command" && kind !== "location" ? correctionLayer(fact) : "project";
          candidates.push({ layer, type: kind, origin: carried ? "person" : "model", fact, ...(typeof input.why === "string" ? { detail: cut(input.why, 400) } : {}), links: linksOf(fact), how: carried ? "the model proposed it, in your own words" : "the model proposed it (its words, not yours)", sourceEventId: e.id, strength: carried ? 2 : 1 });
        }
        break;
      }
      case "file.changed": {
        const t = e.turnId ? turns.get(e.turnId) : undefined;
        if (t && t.files.size < 12) t.files.add(e.payload.path);
        break;
      }
      case "turn.ended": {
        const t = e.turnId ? turns.get(e.turnId) : undefined;
        if (t) t.ended = e.payload.reason;
        break;
      }
      default:
        break;
    }
  }

  // A command that failed, then a related one that worked: the one that works, with why the other did not.
  for (let i = 0; i < commandResults.length; i++) {
    const f = commandResults[i]!;
    if (f.ok) continue;
    const s = commandResults.slice(i + 1).find((r) => r.ok && r.command.trim() !== f.command.trim() && related(r.command, f.command));
    if (!s) continue;
    if (candidates.some((c) => c.type === "command" && c.links.some((l) => l.value === s.command))) continue;
    candidates.push({ layer: "project", type: "command", origin: "tool", fact: `\`${cut(s.command, 160)}\` works here; \`${cut(f.command, 120)}\` failed.`, detail: `What \`${cut(f.command, 120)}\` said: ${firstErrorLine(f.output)}`, links: [{ kind: "command", value: cut(s.command, 400) }], how: "a command that failed, then one that worked", sourceEventId: s.eventId, strength: 2 });
  }

  for (const t of turns.values()) {
    const files = [...t.files];
    const ended = t.ended === "stop" ? "finished" : t.ended ? `ended (${t.ended.replace(/_/g, " ")})` : "not finished";
    // B1: what the person said not to do with this task, kept with its record only (the history layer, never the card).
    const said = t.taskOnly.length > 0 ? `Said for that task only: ${t.taskOnly.map((x) => `"${x}"`).join(" ")} ` : "";
    candidates.push({ layer: "history", type: "task", origin: "person", fact: `Task: ${firstSentence(t.text, 200)}`, detail: `${said}${files.length > 0 ? `Files changed: ${files.join(", ")}. ` : "No files changed. "}It ${ended}.`, links: [...new Set([...files, ...pathsIn(t.text)])].slice(0, 16).map((value) => ({ kind: "file" as const, value })), how: "a task you sent", sourceEventId: t.eventId, strength: 1 });
  }
  return { candidates, corrected, correctedAtSeq, correctionText: said.join(" | ") };
}
