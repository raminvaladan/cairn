/**
 * The scrubber (policy item 14, P9b): before a drafted lesson is shown to the person, everything in it that says who
 * they are or where they work is replaced on this computer by neutral words, and the dialog lists what was replaced.
 *
 *  - the project folder's path            → `<project>` (then the rest of the path, which is the project's own)
 *  - any other path under the home folder → `~`
 *  - the user's and the computer's names  → `the-user`, `the-computer` (as whole words)
 *  - e-mail addresses                     → `someone@example.com`
 *  - anything the app's secret scanner flags (`redactString`, the one the logs use) → `[redacted]`
 *  - the project folder's name            → `the-project` (as a whole word, not where it is a package: `name@1.2`)
 *
 * The same function runs again in the core on what the person sends, so an edit that adds a path or an address is
 * caught before anything leaves (the op answers with the scrubbed fields to read again).
 */
import { hostname, homedir, userInfo } from "node:os";
import { basename } from "node:path";
import type { ScrubReplacement } from "@cairn/protocol";
import { REDACTED, redactString } from "@cairn/logging";

export interface ScrubContext {
  home: string;
  user: string;
  computer: string;
  /** The session's project folder (its first folder), if any. */
  project?: string | undefined;
  /** Windows paths compare without case. */
  caseless?: boolean;
}

/** This computer's names, read once per call (they do not change while the app runs, but tests pass their own). */
export function localContext(project: string | undefined): ScrubContext {
  let user: string;
  try {
    user = userInfo().username;
  } catch {
    user = process.env["USERNAME"] ?? process.env["USER"] ?? "";
  }
  return { home: homedir(), user, computer: hostname(), project, caseless: process.platform === "win32" };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A path prefix in every spelling it takes in output: `\` or `/`, and Git Bash's `/c/…` for a drive path. */
function pathPattern(prefix: string, flags: string): RegExp | undefined {
  const clean = prefix.replace(/[\\/]+$/, "");
  if (clean.length < 3) return undefined;
  const parts = clean.split(/[\\/]+/).map(escape);
  const spellings = [parts.join("[\\\\/]+")];
  const drive = /^([A-Za-z]):$/.exec(clean.split(/[\\/]+/)[0] ?? "");
  if (drive) spellings.push(`/${drive[1]!.toLowerCase()}/${parts.slice(1).join("[\\\\/]+")}`);
  // Ends at a separator, the end, or a character that cannot continue a folder name.
  return new RegExp(`(?:${spellings.join("|")})(?=[\\\\/]|$|[\\s"'\`:;,)\\]>])`, flags);
}

/** A name as a whole word (letters, digits, `_`, `-` and `.` do not continue it), and not a package (`name@1.2`). */
function wordPattern(name: string, flags: string): RegExp | undefined {
  if (name.trim().length < 3) return undefined;
  return new RegExp(`(?<![A-Za-z0-9_.-])${escape(name)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9]|@)`, flags);
}

const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const NEUTRAL_EMAIL = "someone@example.com";

/** Scrubs every field; the replacements are counted per kind and original text. */
export function scrubFields<T extends Record<string, string | undefined>>(fields: T, ctx: ScrubContext): { fields: T; replaced: ScrubReplacement[] } {
  const found = new Map<string, ScrubReplacement>();
  const note = (kind: ScrubReplacement["kind"], from: string, to: string) => {
    const shown = kind === "secret" ? `${from.slice(0, 4)}…` : from.slice(0, 200);
    const k = `${kind}\u0001${shown}`;
    const prior = found.get(k);
    if (prior) prior.count += 1;
    else found.set(k, { kind, from: shown, to, count: 1 });
  };
  const flags = ctx.caseless ? "gi" : "g";
  const steps: { kind: ScrubReplacement["kind"]; re: RegExp | undefined; to: string }[] = [
    { kind: "path", re: ctx.project ? pathPattern(ctx.project, flags) : undefined, to: "<project>" },
    { kind: "home", re: pathPattern(ctx.home, flags), to: "~" },
  ];
  const words: { kind: ScrubReplacement["kind"]; re: RegExp | undefined; to: string }[] = [
    { kind: "user", re: wordPattern(ctx.user, flags), to: "the-user" },
    { kind: "computer", re: wordPattern(ctx.computer, flags), to: "the-computer" },
    { kind: "project", re: ctx.project ? wordPattern(basename(ctx.project.replace(/[\\/]+$/, "")), flags) : undefined, to: "the-project" },
  ];
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (typeof value !== "string") {
      out[key] = value;
      continue;
    }
    let s = value;
    // Secrets first, before a path step could cut one in two.
    const redacted = redactString(s);
    if (redacted !== s) {
      for (const piece of secretsIn(s, redacted)) note("secret", piece, REDACTED);
      s = redacted;
    }
    for (const step of steps) if (step.re) s = s.replace(step.re, (m) => (note(step.kind, m, step.to), step.to));
    s = s.replace(EMAIL, (m) => (m.toLowerCase() === NEUTRAL_EMAIL ? m : (note("email", m, NEUTRAL_EMAIL), NEUTRAL_EMAIL)));
    for (const step of words) if (step.re) s = s.replace(step.re, (m) => (note(step.kind, m, step.to), step.to));
    out[key] = s;
  }
  return { fields: out as T, replaced: [...found.values()].slice(0, 50) };
}

/** The values the scanner replaced, found by walking the original against the redacted text. */
function secretsIn(original: string, redacted: string): string[] {
  const pieces: string[] = [];
  const parts = redacted.split(REDACTED);
  let at = 0;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const before = parts[i]!;
    const start = original.indexOf(before, at) + before.length;
    const next = parts[i + 1]!;
    const end = next.length > 0 ? original.indexOf(next, start) : original.length;
    pieces.push(original.slice(start, end < 0 ? original.length : end).trim() || "a secret");
    at = end < 0 ? original.length : end;
  }
  return pieces.length > 0 ? pieces : ["a secret"];
}
