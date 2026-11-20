/**
 * Q1 (Ramin's policy item 32.2): `ask_user`'s input, a question card with a shape the app enforces. A title and 1 to 4
 * questions; each question is one sentence with 2 to 4 options, each option with one line of what follows from it; one
 * option recommended, with its reason; and whether the decision can be undone. The schema states what is required (so
 * the model is shown it); {@link checkAsk} refuses, in plain words, what a schema cannot say. The loop answers the
 * call itself (the gates of item 32.1, the assumption card, the card): this file decides only whether the shape holds.
 */
import { z } from "zod";

export const MAX_ASK_QUESTIONS = 4;

const AskOptionInput = z.strictObject({
  label: z.string().min(1).max(120).describe("The option, in a few words."),
  consequence: z.string().min(1).max(240).describe("One line: what happens if the person picks it."),
});

export const AskQuestionInput = z.strictObject({
  question: z.string().min(1).max(400).describe("One sentence, ending with a question mark."),
  options: z.array(AskOptionInput).min(2).max(4).describe("2 to 4 options, each with its consequence."),
  recommended: z.string().min(1).max(120).describe("The label of the option you recommend (it is shown first)."),
  reason: z.string().min(1).max(300).describe("Why you recommend it, in one line."),
  reversible: z.boolean().describe("True if the choice can be undone later at small cost; false for anything that deletes, publishes, pays or sends."),
});

export const AskInput = z.strictObject({
  title: z.string().min(1).max(120).describe("A few words naming the decision."),
  questions: z.array(AskQuestionInput).min(1).max(MAX_ASK_QUESTIONS).describe(`1 to ${MAX_ASK_QUESTIONS} questions on one card.`),
  blocks: z
    .array(z.string().min(1).max(64))
    .max(64)
    .optional()
    .describe("Ids of your task-list steps that need the answer. Left out: the step in progress. Other steps go on meanwhile."),
});
export type AskInput = z.infer<typeof AskInput>;

/** A new sentence begins after this one ends: more than one sentence. */
const SECOND_SENTENCE = /[.!?؟]\s+["'«(]?[A-Z؀-ۿ]/u;

/** The shape's rules a schema cannot say, in plain words; undefined when the card can be shown. */
export function checkAsk(input: AskInput): string | undefined {
  const problems: string[] = [];
  input.questions.forEach((q, i) => {
    const n = input.questions.length > 1 ? `Question ${i + 1}` : "The question";
    const text = q.question.trim();
    if (/\n/.test(text) || SECOND_SENTENCE.test(text)) problems.push(`${n} is more than one sentence: ask it in one sentence, and put what the options mean in their consequences.`);
    const labels = q.options.map((o) => o.label.trim().toLowerCase());
    if (new Set(labels).size !== labels.length) problems.push(`${n} has two options with the same label.`);
    if (!labels.includes(q.recommended.trim().toLowerCase())) problems.push(`${n}'s recommended option "${q.recommended}" is not one of its options: give the label of the one you recommend.`);
    if (q.options.some((o) => o.consequence.trim().length < 3)) problems.push(`${n} has an option with no consequence: say in one line what happens if the person picks it.`);
    if (q.reason.trim().length < 3) problems.push(`${n} has no reason for its recommendation.`);
  });
  if (problems.length === 0) return undefined;
  return `Cairn did not show this question card: ${problems.join(" ")} Send ask_user again with the card fixed.`;
}

/**
 * Item 32.6: what is never assumed and never answered by a default, whatever the model says: deleting, publishing,
 * paying, sending a message or a lesson. Read from the question and its options (English and Persian). The words that
 * matched are returned in plain words, so the card says why.
 */
const NEVER: { re: RegExp; why: string }[] = [
  { re: /\b(delet\w*|remov\w*|eras\w*|wip\w*|purg\w*|drop\s+(the\s+)?(table|database|branch)|rm\s+-rf|overwrit\w*|discard\w*|uninstall\w*)\b|حذف|پاک\s?(کن|کردن|شود)/iu, why: "it deletes or overwrites something" },
  { re: /\b(publish\w*|releas\w*|deploy\w*|push\w*|merg\w*|go\s+live|make\s+(it\s+)?public)\b|انتشار|منتشر/iu, why: "it publishes something" },
  { re: /\b(pay\w*|purchas\w*|buy\w*|charg\w*|refund\w*|subscri\w*|invoice\w*|billing)\b|پرداخت|خرید/iu, why: "it pays or charges" },
  { re: /\b(send\w*|e-?mail\w*|message\w*|post(s|ed|ing)?\b|tweet\w*|notif\w*|dm)\b|بفرست|ارسال|پیام/iu, why: "it sends a message" },
  { re: /\blesson\w*\b|درس/iu, why: "it sends a lesson" },
];

export function neverReversible(texts: readonly string[]): string | undefined {
  const all = texts.join("\n");
  const hit = NEVER.find((n) => n.re.test(all));
  return hit?.why;
}
