/**
 * Hides an environment's variable values in what a tool returns (P11). A variable reaches the commands the agent runs,
 * and a command can print it (`echo $TOKEN`, a stack trace, a config dump). Its output goes to the log and to the
 * model, so every value is replaced with `[value of NAME hidden]` before anything is recorded.
 *
 * The honest limit: this hides the value as typed. A command that prints it transformed (base64, reversed, split into
 * characters) is not caught; nor is a value shorter than {@link MIN_MASKED} characters, which would turn ordinary
 * output into noise. The defence is that the model never learns a value, so it cannot ask for a transformation of it on
 * purpose, and the person sees each command before it runs in every mode but Bypass.
 */

/** Values shorter than this are not masked (a 1–3 character value matches everywhere). */
export const MIN_MASKED = 4;

export class Masker {
  readonly #pairs: { value: string; label: string }[];
  /** The longest masked value: a streamed chunk keeps this many characters minus one back until the next arrives. */
  readonly longest: number;

  constructor(variables: Readonly<Record<string, string>>) {
    // Longer values first, so a value that contains another is hidden whole.
    this.#pairs = Object.entries(variables)
      .filter(([, v]) => v.length >= MIN_MASKED)
      .map(([name, value]) => ({ value, label: `[value of ${name} hidden]` }))
      .sort((a, b) => b.value.length - a.value.length);
    this.longest = this.#pairs.reduce((n, p) => Math.max(n, p.value.length), 0);
  }

  get empty(): boolean {
    return this.#pairs.length === 0;
  }

  mask(text: string): string {
    let out = text;
    for (const p of this.#pairs) if (out.includes(p.value)) out = out.split(p.value).join(p.label);
    return out;
  }

  /**
   * For streamed output: masks `text` and splits it into what is safe to send now and what must wait (the last
   * `longest - 1` characters could be the start of a value whose end has not arrived).
   */
  streamed(text: string): { now: string; held: string } {
    const masked = this.mask(text);
    const hold = Math.max(0, this.longest - 1);
    if (hold === 0 || masked.length <= hold) return hold === 0 ? { now: masked, held: "" } : { now: "", held: masked };
    return { now: masked.slice(0, masked.length - hold), held: masked.slice(masked.length - hold) };
  }
}
