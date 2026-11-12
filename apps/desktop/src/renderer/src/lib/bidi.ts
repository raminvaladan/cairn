/**
 * Direction rules for text the user or the model writes (brief §6.6). Pure functions, so they are unit-tested.
 *
 * A block's direction comes from its own letters, not from its first one. HTML's `dir="auto"` takes the first
 * strong character, which turns "React یک کتابخانه است" left-to-right because it starts with a Latin word, and Persian
 * technical writing starts with an English term all the time. Here a block is right-to-left when its Arabic-script
 * letters outnumber its Latin ones; inline code, URLs and file paths are left out of the count, and a tie goes to
 * the first strong letter.
 */

export type Direction = "rtl" | "ltr";

/** Arabic, Arabic Supplement, Arabic Extended-A/B, presentation forms: the letters Persian is written in. */
const RTL_LETTER = /[\u0600-\u06FF\u0750-\u077F\u0870-\u08FF\uFB50-\uFDFF\uFE70-\uFEFC]/u;
/** Hebrew too, so a Hebrew block is right-to-left as well. */
const HEBREW_LETTER = /[\u0590-\u05FF]/u;
const LATIN_LETTER = /[A-Za-z\u00C0-\u024F]/u;
/** Arabic-Indic and Persian digits, and the Arabic marks that are not letters, do not decide a direction. */
const NOT_A_LETTER = /[\u0660-\u0669\u06F0-\u06F9\u060C\u061B\u061F\u066A-\u066D\u06D4]|\p{M}/u;

/** Spans that never count: `inline code`, URLs, e-mail-like and path-like tokens. */
const IGNORED = /`[^`]*`|\bhttps?:\/\/\S+|\b[\w.-]+@[\w.-]+\.\w+|(?:[\w.-]*[\\/])+[\w.-]+/gu;

export interface LetterCount {
  rtl: number;
  ltr: number;
  first: Direction | undefined;
}

export function countLetters(text: string): LetterCount {
  const cleaned = text.replace(IGNORED, " ");
  let rtl = 0;
  let ltr = 0;
  let first: Direction | undefined;
  for (const ch of cleaned) {
    if (NOT_A_LETTER.test(ch)) continue;
    if (RTL_LETTER.test(ch) || HEBREW_LETTER.test(ch)) {
      rtl++;
      first ??= "rtl";
    } else if (LATIN_LETTER.test(ch)) {
      ltr++;
      first ??= "ltr";
    }
  }
  return { rtl, ltr, first };
}

/** The direction of one block of text. Text with no letters at all is left-to-right (numbers, symbols, code). */
export function blockDirection(text: string, fallback: Direction = "ltr"): Direction {
  const { rtl, ltr, first } = countLetters(text);
  if (rtl > ltr) return "rtl";
  if (ltr > rtl) return "ltr";
  return first ?? fallback;
}

export function hasRtl(text: string): boolean {
  return countLetters(text).rtl > 0;
}

/**
 * Arabic Yeh and Kaf, written by Arabic keyboards and many models, shown as Persian Yeh and Keheh (brief §6.6). For
 * display only: it is applied to prose text, never to code, and never to what is copied from a code block.
 * U+064A ي → U+06CC ی, U+0643 ك → U+06A9 ک, U+0649 ى (Alef Maksura, often typed for final Yeh) → U+06CC ی.
 */
export function persianLetters(text: string): string {
  return text.replace(/[\u064A\u0649]/gu, "\u06CC").replace(/\u0643/gu, "\u06A9");
}

/** One piece of a right-to-left line: plain text, or a left-to-right run to isolate so it keeps its own order. */
export interface Run {
  text: string;
  ltr: boolean;
}

/**
 * Splits text inside a right-to-left block into runs, marking each left-to-right run: a sequence that starts and
 * ends with a Latin letter or digit and may hold Latin words, digits, spaces and the punctuation identifiers and
 * versions use (`.`, `-`, `_`, `/`, `+`, `#`, `@`, `:`, `=`). Isolated, "C++" stays "C++" (the bidi algorithm alone
 * shows "++C" at the end of a Persian sentence) and "Node 24.22" keeps its order next to Persian punctuation.
 * A Latin run's trailing punctuation that belongs to the sentence (a final "." or ",") is left outside it, except the
 * symbols that are part of the name ("C++", "C#", "F#").
 * Digits alone are not isolated: Persian sentences carry numbers natively and the bidi algorithm places them right.
 */
export function splitRuns(text: string): Run[] {
  const runs: Run[] = [];
  // A Latin letter, or a number followed (after spaces) by a Latin letter, starts a run; the run goes on through Latin-friendly
  // characters and ends at the last letter, digit, or name symbol (+, #) before something else.
  const LTR_RUN = /(?:[A-Za-z\u00C0-\u024F]|\d[\d.,:]*[ ]*(?=[A-Za-z]))[A-Za-z\u00C0-\u024F0-9 .\-_/+#@:=']*/gu;
  let last = 0;
  for (const match of text.matchAll(LTR_RUN)) {
    let run = match[0];
    // Trim what does not belong to the name: trailing spaces and sentence punctuation (keep +, # and a closing letter).
    const trimmed = run.replace(/[ .\-_/@:=']+$/u, "");
    run = trimmed;
    const start = match.index;
    if (start > last) runs.push({ text: text.slice(last, start), ltr: false });
    runs.push({ text: run, ltr: true });
    last = start + run.length;
  }
  if (last < text.length) runs.push({ text: text.slice(last), ltr: false });
  return mergeAdjacent(runs);
}

function mergeAdjacent(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const run of runs) {
    if (run.text === "") continue;
    const prev = out[out.length - 1];
    if (prev && prev.ltr === run.ltr) prev.text += run.text;
    else out.push({ ...run });
  }
  return out;
}
