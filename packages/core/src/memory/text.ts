/**
 * The memory service's text helpers (M1): words normalised the same way when a memory is filed and when it is
 * searched, so the blind index (HMACs of these words) finds a memory by any form of its words. English and Persian.
 * No model, no network.
 */

const STOP = new Set(
  (
    "a an the and or but if then else of to in on at by for from with without into onto over under is are was were be been being " +
    "it its this that these those there here i me my we our you your he she they them their his her as so do does did done " +
    "can could should would will shall may might must not no yes ok okay please just also only very too than what which who " +
    "when where why how all any some each every more most less much many one two use using used make made get got have has had " +
    "و در به از که این آن را با برای یک تا هم یا اما اگر پس هر چه چی کی کجا چرا چطور است هست نیست بود شد می را ها های من ما تو شما او آنها"
  ).split(/\s+/),
);

/** The same letter, one way: Arabic yeh and kaf as Persian, no diacritics, no zero-width joiners, lower case. */
export function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[ً-ٰٟ]/g, "")
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[‌‍]/g, " ")
    .toLowerCase();
}

/** A word's stem: English plural and verb endings cut, Persian plural endings cut. Good enough for recall, not grammar. */
export function stem(word: string): string {
  if (/^[a-z]/.test(word)) {
    if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
    if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
    if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
    if (word.length > 4 && word.endsWith("es") && /(?:ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
    if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
    return word;
  }
  for (const end of ["های", "ها", "ان"]) if (word.length > end.length + 2 && word.endsWith(end)) return word.slice(0, -end.length);
  return word;
}

/** The words of a text that carry meaning: normalised, stemmed, no stop words, no one-letter words, at most 200. */
export function terms(text: string): string[] {
  const out = new Set<string>();
  for (const raw of normalise(text).split(/[^\p{L}\p{N}_@.-]+/u)) {
    const w = raw.replace(/^[.@-]+|[.@-]+$/g, "");
    if (w.length < 2 || STOP.has(w)) continue;
    out.add(stem(w));
    // A dotted or slashed name ("vite.config.ts", "@cairn/db") is also found by its parts.
    if (/[.@/-]/.test(w)) for (const part of w.split(/[.@/-]+/)) if (part.length >= 2 && !STOP.has(part)) out.add(stem(part));
    if (out.size >= 200) break;
  }
  return [...out];
}

/** Ordered meaningful tokens for blind adjacent-token indexing. Unlike {@link terms}, this preserves order and repeats. */
export function orderedTerms(text: string): string[] {
  const out: string[] = [];
  for (const raw of normalise(text).split(/[^\p{L}\p{N}_@.-]+/u)) {
    const w = raw.replace(/^[.@-]+|[.@-]+$/g, "");
    if (w.length < 2 || STOP.has(w)) continue;
    out.push(stem(w));
    if (out.length >= 4000) break;
  }
  return out;
}

/** Share of words two texts have in common (Jaccard over {@link terms}). */
export function overlap(a: string, b: string): number {
  const x = new Set(terms(a));
  const y = new Set(terms(b));
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
}

const NEGATION = /\b(?:not|never|no|don'?t|do not|doesn'?t|isn'?t|aren'?t|won'?t|stop|avoid|instead of)\b|(?:^|\s)(?:نه|نکن|نباید|هرگز|هیچ‌?وقت|بدون)(?:\s|$)/i;
export const hasNegation = (text: string): boolean => NEGATION.test(text);

/** File paths a text names: relative or absolute, with an extension or a trailing slash. */
export function pathsIn(text: string): string[] {
  const out = new Set<string>();
  const re = /(?:^|[\s`'"([])((?:[A-Za-z]:[\\/]|\.{0,2}[\\/])?(?:[\w@.-]+[\\/])*[\w@-]+(?:\.[\w@-]+)*\.[A-Za-z][\w]{0,7})(?=$|[\s`'"),.:;!?\]])/g;
  for (const m of text.matchAll(re)) {
    const p = m[1]!;
    if (/^\d+(?:\.\d+)+$/.test(p) || /^(?:e\.g|i\.e|etc)\.?$/i.test(p) || /^https?:/i.test(p)) continue;
    if (!/[\\/]/.test(p) && !/\.(?:[cm]?[jt]sx?|json|md|ya?ml|toml|lock|css|scss|html|py|rs|go|cs|java|kt|swift|sql|sh|ps1|txt|env|config|xml|gradle|vue|svelte)$/i.test(p)) continue;
    out.add(p.replace(/\\/g, "/").replace(/^\.\//, ""));
    if (out.size >= 16) break;
  }
  return [...out];
}

/** npm-style package names a text names ("react@19", "@cairn/db", "vitest"): only scoped names or name@version. */
export function packagesIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:^|[\s`'"(])(@[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*|[a-z0-9][\w.-]*(?=@\d))/g)) {
    out.add(m[1]!.toLowerCase());
    if (out.size >= 16) break;
  }
  return [...out];
}

/** Commands in backticks a text names (`pnpm test`), the way a person writes them. */
export function commandsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/`([^`\n]{2,200})`/g)) {
    const c = m[1]!.trim();
    if (/^(?:pnpm|npm|npx|yarn|node|git|python|py|pip|cargo|go|dotnet|make|docker|tsc|vitest|eslint|bash|sh|pwsh|powershell)\b/i.test(c)) out.add(c);
  }
  return [...out].slice(0, 8);
}

/** The first sentence of a text, cut at a word to at most `max` characters. */
export function firstSentence(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  const end = one.search(/(?<=[.!?؟])\s/);
  const s = end > 0 && end < max ? one.slice(0, end) : one;
  return cut(s, max);
}

/** At most `max` characters, cut at a word, with "…" when cut. */
export function cut(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const at = one.lastIndexOf(" ", max - 1);
  return `${one.slice(0, at > max * 0.6 ? at : max - 1)}…`;
}
