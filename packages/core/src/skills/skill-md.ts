/**
 * The open `SKILL.md` format (P13, brief §8), read as public skills are written: a folder with a `SKILL.md` whose
 * front matter (between `---` lines) gives at least `name` and `description`, then a Markdown body, and any other files
 * beside it (scripts, references, assets).
 *
 * The loader never rewrites a skill. The bytes on disk are what the model is given (the body after the front matter,
 * as written) and what the SHA-256 is taken of; a skill installed from a folder is copied byte for byte.
 *
 * Front matter is read with a small YAML subset, enough for what public skills use: `key: value`, quoted values,
 * folded (`>`) and literal (`|`) blocks, and nested maps or lists (kept as raw text, not interpreted). Anything this
 * reader does not understand is kept as text and never executed: a skill is text (U6).
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const SKILL_FILE = "SKILL.md";
/** The open format's limits: a name of lowercase letters, digits and hyphens up to 64 characters; a description up to 1,024. */
export const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const DESCRIPTION_MAX = 1024;
/** What one skill folder may hold before Cairn refuses it (a skill is a few files of text, not a project). */
export const MAX_FILES = 200;
export const MAX_BYTES = 5 * 1024 * 1024;

export interface ParsedSkill {
  name: string;
  description: string;
  /** Every top-level front matter key, as text (nested values kept raw). */
  frontMatter: Record<string, string>;
  /** The Markdown after the front matter, exactly as written (line endings included). */
  body: string;
  /** The SKILL.md bytes as read. */
  raw: Buffer;
  sha256: string;
}

export class SkillFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillFormatError";
  }
}

/** Reads a SKILL.md's bytes. Throws {@link SkillFormatError} with a plain sentence when it is not a valid skill. */
export function parseSkillMd(raw: Buffer): ParsedSkill {
  let text = raw.toString("utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const open = /^---[ \t]*\r?\n/.exec(text);
  if (!open) throw new SkillFormatError("SKILL.md does not start with front matter (a line of three dashes, then name and description).");
  const rest = text.slice(open[0].length);
  const close = /(^|\r?\n)---[ \t]*(\r?\n|$)/.exec(rest);
  if (!close) throw new SkillFormatError("SKILL.md's front matter is not closed by a line of three dashes.");
  const yaml = rest.slice(0, close.index);
  const body = rest.slice(close.index + close[0].length);
  const frontMatter = readFrontMatter(yaml);
  const name = frontMatter["name"]?.trim() ?? "";
  const description = (frontMatter["description"] ?? "").trim();
  if (!name) throw new SkillFormatError("SKILL.md's front matter has no name.");
  if (!NAME_RE.test(name)) throw new SkillFormatError(`The skill name "${name.slice(0, 80)}" is not valid: use lowercase letters, digits and hyphens, at most 64 characters.`);
  if (!description) throw new SkillFormatError("SKILL.md's front matter has no description.");
  if (description.length > DESCRIPTION_MAX) throw new SkillFormatError(`The description is ${description.length} characters; the format allows ${DESCRIPTION_MAX}.`);
  return { name, description, frontMatter, body, raw, sha256: createHash("sha256").update(raw).digest("hex") };
}

function unquote(v: string): string {
  const t = v.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
    try {
      return JSON.parse(t) as string;
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.length >= 2 && t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
  return t;
}

/** The YAML subset described above. Top-level keys only; a nested block is kept as its raw text. */
function readFrontMatter(yaml: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = yaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+)[ \t]*:(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!;
    const value = m[2]!.trim();
    const block: string[] = [];
    let j = i + 1;
    while (j < lines.length && (lines[j]!.trim() === "" || /^[ \t]/.test(lines[j]!))) block.push(lines[j++]!);
    while (block.length > 0 && block[block.length - 1]!.trim() === "") block.pop();
    if (value === ">" || value === ">-" || value === "|" || value === "|-") {
      const indent = Math.min(...block.filter((b) => b.trim()).map((b) => /^[ \t]*/.exec(b)![0].length));
      const parts = block.map((b) => b.slice(Number.isFinite(indent) ? indent : 0));
      out[key] = value.startsWith(">") ? parts.join(" ").replace(/\s+/g, " ").trim() : parts.join("\n");
      i = j - 1;
    } else if (value === "" && block.length > 0) {
      out[key] = block.join("\n");
      i = j - 1;
    } else {
      // A plain value may continue on more-indented lines (YAML folds them with spaces).
      const cont = block.filter((b) => b.trim()).map((b) => b.trim());
      out[key] = unquote([value, ...cont].join(" "));
      i = j - 1;
    }
  }
  return out;
}

export interface SkillFolder {
  dir: string;
  skill: ParsedSkill;
  /** Every file in the folder except SKILL.md, relative, with forward slashes, sorted. */
  files: string[];
  bytes: number;
}

/**
 * Reads a skill folder: its SKILL.md and the list of files beside it. A symbolic link or junction anywhere in it is
 * refused (a copied skill must not reach outside its own folder), as is a folder over {@link MAX_FILES} or {@link MAX_BYTES}.
 */
export function readSkillFolder(dir: string): SkillFolder {
  let raw: Buffer;
  try {
    raw = readFileSync(join(dir, SKILL_FILE));
  } catch {
    throw new SkillFormatError("This folder has no SKILL.md, so it is not a skill.");
  }
  const skill = parseSkillMd(raw);
  const files: string[] = [];
  let bytes = raw.length;
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw new SkillFormatError(`The skill holds a link (${relative(dir, full).split(sep).join("/")}), which Cairn does not copy.`);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        const rel = relative(dir, full).split(sep).join("/");
        bytes += rel === SKILL_FILE ? 0 : st.size;
        if (rel !== SKILL_FILE) files.push(rel);
        if (files.length > MAX_FILES) throw new SkillFormatError(`The skill holds more than ${MAX_FILES} files; a skill is a few files of text.`);
        if (bytes > MAX_BYTES) throw new SkillFormatError(`The skill is larger than ${MAX_BYTES / 1024 / 1024} MB; a skill is a few files of text.`);
      }
    }
  };
  walk(dir);
  files.sort();
  return { dir, skill, files, bytes };
}

/** File extensions that can run as a program: listed in the install warning (Cairn never runs them itself). */
export const RUNNABLE = /\.(?:ps1|psm1|bat|cmd|exe|com|msi|vbs|js|mjs|cjs|ts|py|sh|bash|rb|pl|jar|scr)$/i;
