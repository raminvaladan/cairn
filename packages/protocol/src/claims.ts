/**
 * SP2 (Ramin's policy item 22.2): a numeric claim names its sample. This reads the numbers a model's report claims, by
 * code, so the window and the proof card can show which of them say how they were measured and which do not.
 *
 * Two kinds are read:
 * - `tests`: a claim about tests passing or failing ("all 12 tests pass", "the tests are green"). Its sample is the
 *   run itself, so it is judged against what Cairn saw (the card's counts), never against the model's words.
 * - `number`: a measured quantity: a time, a size, a percentage, a speed-up ("3x faster", "40 MB less", "cut by 30 %").
 *   It is supported only when the same sentence names its sample (how many runs or samples, or a median of N) and, for
 *   a time, a size or a speed-up, the conditions it was measured under (on mains, the CPU load, the machine).
 *
 * Counts of things (3 files, 2 functions), line numbers, versions, dates, list numbers and anything in code are not
 * measurements and are not read. Pure, no I/O: the renderer imports it.
 */

export type ClaimKind = "tests" | "number";

export interface Claim {
  /** The sentence the claim is in, trimmed. */
  text: string;
  kind: ClaimKind;
  /** The number as written ("12", "3x", "40 MB"), or "all" for "all tests pass". */
  value: string;
  /** For `tests`: the count claimed to pass (undefined for "all"), and whether it claims a failure instead. */
  passed?: number | undefined;
  failing?: boolean;
  /** For `number`: whether the sentence names its sample and, where needed, its conditions. */
  sample: boolean;
  conditions: boolean;
  needsConditions: boolean;
}

const MAX_CLAIMS = 32;

/** Code and links are not claims: fenced blocks, inline code and URLs are blanked (same length, so offsets hold). */
function blankCode(text: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return text
    .replace(/```[\s\S]*?(```|$)/g, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/\bhttps?:\/\/\S+/g, blank)
    .replace(/(?:[A-Za-z]:)?(?:[\w.-]+[\\/])+[\w.-]+/g, blank);
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"«(])|\n+/)
    .map((s) => s.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim())
    .filter((s) => s.length > 0);
}

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, twenty: 20 };
const N = String.raw`(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty)`;

/** The sentence says how many runs or samples the number comes from. */
const SAMPLE = new RegExp(
  String.raw`\b${N}\s+(?:runs?|samples?|times\b|trials?|iterations?|measurements?|repeats?|repetitions?|attempts?)\b|\bn\s*=\s*\d+|\b(?:median|mean|average|p\d{2})\s+(?:of|over|across)\s+${N}\b|\bover\s+${N}\s+(?:runs?|samples?|tries)\b|\b(?:once|twice)\b`,
  "i",
);
/** The sentence says the conditions it was measured under. */
const CONDITIONS = /\b(?:on mains|mains power|on battery|plugged in|cpu|load|idle|quiet|this laptop|this machine|the machine|on (?:a|this|my|the) (?:laptop|machine|computer|desktop)|cold start|warm|ci\b|in ci|battery status)/i;

/** A measured quantity: a number with a unit of time, size, rate or ratio. */
const MEASURE = new RegExp(
  String.raw`(?<![\w.])(\d+(?:[.,]\d+)?)\s*(%|percent\b|ms\b|milliseconds?\b|µs\b|s\b|secs?\b|seconds?\b|min\b|mins?\b|minutes?\b|h\b|hours?\b|[KMGT]i?B\b|bytes?\b|kb\b|mb\b|gb\b|x\b|×|times (?:faster|slower|smaller|larger|bigger|less|more|quicker|fewer)\b|fps\b|req\/s\b|tokens?\b)`,
  "gi",
);
const TIME_OR_SIZE = /^(?:ms|milliseconds?|µs|s|secs?|seconds?|min|mins?|minutes?|h|hours?|[KMGT]i?B|bytes?|kb|mb|gb|x|×|times .*|fps|req\/s)$/i;

/** A claim about tests passing or failing. */
const TESTS = new RegExp(
  String.raw`\b(?:(all|every|each)\s+(?:of\s+the\s+)?(?:(\d+)\s+)?|(\d+)\s+(?:of\s+(?:the\s+)?\d+\s+)?|the\s+)(?:unit\s+|e2e\s+|end-to-end\s+)?(tests?|specs?|checks?)\b[^.!?\n]{0,40}?\b(pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|fail(?:s|ed|ing)?|red|broken)\b`,
  "i",
);

/** Every numeric claim in a model's text, in order (at most 32). */
export function claimsOf(text: string): Claim[] {
  const out: Claim[] = [];
  for (const raw of sentences(blankCode(text))) {
    const s = raw.replace(/\s+/g, " ");
    if (s.length < 3) continue;
    const sample = SAMPLE.test(s);
    const conditions = CONDITIONS.test(s);
    const t = TESTS.exec(s);
    if (t) {
      const failing = /fail|red|broken/i.test(t[5] ?? "");
      const count = t[2] ?? t[3];
      out.push({ text: s.slice(0, 400), kind: "tests", value: count ?? (t[1] ? "all" : "the"), ...(count ? { passed: failing ? undefined : Number(count) } : {}), failing, sample: true, conditions: true, needsConditions: false });
      if (out.length >= MAX_CLAIMS) break;
    }
    // The rest of the sentence may claim a measurement too ("all tests pass and it is 2x faster").
    const rest = t ? s.slice(0, t.index) + " ".repeat(t[0].length) + s.slice(t.index + t[0].length) : s;
    MEASURE.lastIndex = 0;
    let m: RegExpExecArray | null;
    let any: { value: string; needs: boolean } | undefined;
    while ((m = MEASURE.exec(rest))) {
      const before = rest.slice(Math.max(0, m.index - 12), m.index);
      // A version ("Node 22.12"), a line ("line 42"), a step, a year or a list number is not a measurement.
      if (/(?:\bv|version\s*|line\s*|lines\s*|step\s*|round\s*|#|node\s*|react\s*|vitest\s*|pnpm\s*|npm\s*)$/i.test(before)) continue;
      const unit = m[2]!.toLowerCase();
      const needs = TIME_OR_SIZE.test(unit);
      any = { value: m[0].trim(), needs: (any?.needs ?? false) || needs };
      break;
    }
    if (!any) continue;
    out.push({ text: s.slice(0, 400), kind: "number", value: any.value, sample, conditions, needsConditions: any.needs });
    if (out.length >= MAX_CLAIMS) break;
  }
  return out;
}

/** A `number` claim is supported when it names its sample and, for a time, a size or a speed-up, its conditions. */
export function claimSupported(c: Claim): boolean {
  if (c.kind === "tests") return true;
  return c.sample && (!c.needsConditions || c.conditions);
}

/** Why a `number` claim is not supported, in plain words; undefined when it is. */
export function claimWhy(c: Claim): string | undefined {
  if (claimSupported(c)) return undefined;
  if (!c.sample && c.needsConditions && !c.conditions) return "names no sample (how many runs) and no conditions (mains, load)";
  if (!c.sample) return "names no sample (how many runs or samples)";
  return "names no conditions (mains or battery, the load)";
}

/** "twelve" → 12; digits as they are. */
export function numberWord(w: string): number | undefined {
  if (/^\d+$/.test(w)) return Number(w);
  return WORD_NUMBERS[w.toLowerCase()];
}
