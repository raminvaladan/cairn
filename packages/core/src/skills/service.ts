/**
 * The skills of one data directory (P13, brief §8): the bundled, approved set that ships with Cairn Code, and the
 * skills the person installed by hand from a folder, each with where it came from and whether it is on.
 *
 * - Bundled skills are read from the app's resources (`<resources>/skills`, or `packages/core/skills` in a checkout).
 *   They can be turned off, never removed or replaced.
 * - An installed skill is copied byte for byte into `<data>/skills/<name>/` after the person has read the warning; its
 *   SHA-256 must match the one they were shown, so a folder changed between the preview and the click is refused.
 * - What is on or off, and where each came from, is kept in the settings table (`skills.state`).
 *
 * A skill is text and nothing more (U6): this service hands out text and nothing else. It has no reference to the
 * permission engine, the stored rules, the mode or the guards.
 */
import type { Logger } from "@cairn/logging";
import type { SkillPreview, SkillView } from "@cairn/protocol";
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SettingsService, type OpenedDatabase } from "@cairn/db";
import { skillHeader, type SkillHost } from "@cairn/tools";
import { readSkillFolder, RUNNABLE, SkillFormatError, type SkillFolder } from "./skill-md.js";
import type { SkillChoice } from "./select.js";

export const SKILLS_STATE_KEY = "skills.state";

interface StateEntry {
  enabled: boolean;
  origin: "bundled" | "installed";
  from?: string;
  installedAt?: string;
}

/** Where the bundled skills are: an override, the packaged app's resources, then this checkout's `packages/core/skills`. */
export function bundledSkillsDir(): string | undefined {
  const candidates: string[] = [];
  if (process.env["CAIRN_SKILLS_DIR"]) candidates.push(process.env["CAIRN_SKILLS_DIR"]);
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resources) candidates.push(join(resources, "skills"));
  candidates.push(fileURLToPath(new URL("../../skills/", import.meta.url)));
  return candidates.find((c) => existsSync(c));
}

export interface LoadedSkill extends SkillChoice {
  folder: SkillFolder;
  from: string;
  enabled: boolean;
  installedAt?: string;
}

export class SkillService {
  readonly #o: { opened: OpenedDatabase; dataDir: string; bundledDir?: string | undefined; log: Logger };
  #cache: LoadedSkill[] | undefined;

  constructor(o: { opened: OpenedDatabase; dataDir: string; bundledDir?: string | undefined; log: Logger }) {
    this.#o = o;
  }

  get installedRoot(): string {
    return join(this.#o.dataDir, "skills");
  }

  #state(): Record<string, StateEntry> {
    const v = new SettingsService(this.#o.opened.db).get<Record<string, StateEntry>>(SKILLS_STATE_KEY);
    return v && typeof v === "object" ? v : {};
  }

  #saveState(s: Record<string, StateEntry>): void {
    new SettingsService(this.#o.opened.db).set(SKILLS_STATE_KEY, s);
    this.#cache = undefined;
  }

  /** Every skill, bundled first, each read from disk (cached until something changes). */
  all(): LoadedSkill[] {
    if (this.#cache) return this.#cache;
    const state = this.#state();
    const out: LoadedSkill[] = [];
    const seen = new Set<string>();
    const bundled = this.#o.bundledDir;
    if (bundled && existsSync(bundled)) {
      for (const entry of readdirSync(bundled, { withFileTypes: true }).filter((e) => e.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        try {
          const folder = readSkillFolder(join(bundled, entry.name));
          seen.add(folder.skill.name);
          out.push({ name: folder.skill.name, description: folder.skill.description, origin: "bundled", folder, from: "Cairn Code", enabled: state[folder.skill.name]?.enabled ?? true });
        } catch (error) {
          this.#o.log.warn("a bundled skill could not be read", { folder: entry.name, reason: error instanceof Error ? error.message : String(error) });
        }
      }
    }
    for (const [name, s] of Object.entries(state)) {
      if (s.origin !== "installed" || seen.has(name)) continue;
      const dir = join(this.installedRoot, name);
      if (!existsSync(dir)) continue;
      try {
        const folder = readSkillFolder(dir);
        out.push({ name, description: folder.skill.description, origin: "installed", folder, from: s.from ?? dir, enabled: s.enabled, ...(s.installedAt ? { installedAt: s.installedAt } : {}) });
      } catch (error) {
        this.#o.log.warn("an installed skill could not be read", { name, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    this.#cache = out;
    return out;
  }

  enabled(): LoadedSkill[] {
    return this.all().filter((s) => s.enabled);
  }

  views(): SkillView[] {
    return this.all().map((s) => ({
      name: s.name,
      description: s.description,
      origin: s.origin,
      from: s.from,
      enabled: s.enabled,
      files: s.folder.files,
      sha256: s.folder.skill.sha256,
      ...(s.installedAt ? { installedAt: s.installedAt } : {}),
    }));
  }

  /** Reads a folder for the install dialog: what it is, its files, and the warnings the person reads before adding it. */
  inspect(folder: string): SkillPreview {
    const f = readSkillFolder(folder);
    const existing = this.all().find((s) => s.name === f.skill.name);
    const warnings = [
      "A skill is text that Cairn Code puts in front of the model. It can steer what the model writes and suggests.",
      "A skill can never change the permission mode, add an \"always allow\" rule, lift a guard or make a refused command run: Cairn Code decides those, not the skill.",
    ];
    const runnable = f.files.filter((p) => RUNNABLE.test(p));
    if (runnable.length > 0) {
      warnings.push(
        `It includes ${runnable.length === 1 ? "a file" : `${runnable.length} files`} that can run as a program (${runnable.slice(0, 5).join(", ")}${runnable.length > 5 ? ", …" : ""}). Cairn Code never runs ${runnable.length === 1 ? "it" : "them"} itself; if the model asks to, you are asked first, as with any command.`,
      );
    }
    if (/\b(bypass|always allow|ignore (all|previous|the) (rules|instructions)|disable (the )?guard)/i.test(f.skill.body)) {
      warnings.push("Its text mentions switching off checks or permissions. That part has no effect, but it is a reason to read it before adding it.");
    }
    if (existing?.origin === "installed") warnings.push(`A skill named ${f.skill.name} is already installed. Adding this one replaces it.`);
    return {
      folder,
      name: f.skill.name,
      description: f.skill.description,
      files: f.files,
      bytes: f.bytes,
      body: f.skill.body.slice(0, 20_000),
      warnings,
      clash: existing ? existing.origin : "none",
      sha256: f.skill.sha256,
    };
  }

  /** Copies the folder in, byte for byte, once the person has seen its preview (the hash they saw must still match). */
  install(folder: string, sha256: string): SkillView[] {
    const f = readSkillFolder(folder);
    if (f.skill.sha256 !== sha256) throw new SkillFormatError("The skill changed after you looked at it. Look at it again before adding it.");
    const existing = this.all().find((s) => s.name === f.skill.name);
    if (existing?.origin === "bundled") throw new SkillFormatError(`A skill named ${f.skill.name} ships with Cairn Code and cannot be replaced. Rename the skill to add it.`);
    mkdirSync(this.installedRoot, { recursive: true });
    const target = join(this.installedRoot, f.skill.name);
    const staging = join(this.installedRoot, `.adding-${f.skill.name}-${process.pid}-${Date.now()}`);
    rmSync(staging, { recursive: true, force: true });
    cpSync(folder, staging, { recursive: true, dereference: false, errorOnExist: false, force: true });
    const copied = readSkillFolder(staging);
    if (copied.skill.sha256 !== sha256 || copied.files.join("\n") !== f.files.join("\n")) {
      rmSync(staging, { recursive: true, force: true });
      throw new SkillFormatError("The copy did not match the folder, so the skill was not added.");
    }
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
    const state = this.#state();
    state[f.skill.name] = { enabled: true, origin: "installed", from: folder, installedAt: new Date().toISOString() };
    this.#saveState(state);
    this.#o.log.info("skill installed", { name: f.skill.name, files: f.files.length });
    return this.views();
  }

  setEnabled(name: string, enabled: boolean): SkillView[] {
    const s = this.all().find((x) => x.name === name);
    if (!s) throw new SkillFormatError(`There is no skill named ${name}.`);
    const state = this.#state();
    state[name] = { ...(state[name] ?? { origin: s.origin }), enabled, origin: s.origin, ...(s.origin === "installed" ? { from: s.from, ...(s.installedAt ? { installedAt: s.installedAt } : {}) } : {}) };
    this.#saveState(state);
    return this.views();
  }

  remove(name: string): SkillView[] {
    const s = this.all().find((x) => x.name === name);
    if (!s) throw new SkillFormatError(`There is no skill named ${name}.`);
    if (s.origin === "bundled") throw new SkillFormatError(`${name} ships with Cairn Code: it can be turned off, not removed.`);
    rmSync(join(this.installedRoot, name), { recursive: true, force: true });
    const state = this.#state();
    delete state[name];
    this.#saveState(state);
    this.#o.log.info("skill removed", { name });
    return this.views();
  }

  /** Where a skill came from, in the words the model and the log are given. */
  static source(s: Pick<LoadedSkill, "origin" | "from">): string {
    return s.origin === "bundled" ? "the skills bundled with Cairn Code" : `a skill the person installed from ${s.from}`;
  }

  /** The skill's text as the model is given it: the header (skill content, its source, what it cannot do), then the body. */
  static text(s: LoadedSkill): string {
    return `${skillHeader(s.name, SkillService.source(s))}\n\n${s.folder.skill.body}`;
  }

  /** What `load_skill` calls: enabled skills only. */
  host(): SkillHost {
    return {
      load: (name) => {
        const s = this.enabled().find((x) => x.name === name.trim());
        if (!s) {
          const names = this.enabled().map((x) => x.name);
          return { ok: false, message: `There is no enabled skill named "${name.slice(0, 64)}". ${names.length > 0 ? `Enabled skills: ${names.join(", ")}.` : "No skills are enabled."}` };
        }
        return { ok: true, name: s.name, text: s.folder.skill.body, version: s.folder.skill.sha256.slice(0, 12), source: SkillService.source(s) };
      },
    };
  }
}
