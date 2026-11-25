/**
 * Environments in full (brief §6.5, P11): create, edit, list, the variables through secure storage, the worktrees of
 * their sessions, and removal.
 *
 * A variable's value is written to the secret store (ciphertext in `secrets`) and read back only for two callers: a
 * command the agent runs in that environment ({@link EnvironmentService.variablesFor}) and the person asking to see it
 * ({@link EnvironmentService.reveal}). The tables hold its name; nothing here logs a value.
 */
import { existsSync, mkdirSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { SettingsService, type OpenedDatabase, type SecretStore, type WorktreeRow } from "@cairn/db";
import type { Logger } from "@cairn/logging";
import type { EnvironmentSave, EnvironmentView, FolderView, RemovalPlan, RemovalReport } from "@cairn/protocol";
import { VariableName } from "@cairn/protocol";
import { folderKey } from "../session/agent.js";
import { git, probeRepo } from "./git.js";
import { removeWorktree, worktreeFacts } from "./worktrees.js";
import { EnvironmentError } from "./errors.js";

export { EnvironmentError };

export async function createProject(parent: string, name: string): Promise<string> {
  if (!isAbsolute(parent) || !statSync(parent, { throwIfNoEntry: false })?.isDirectory()) {
    throw new EnvironmentError("Choose an existing parent folder.");
  }
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new EnvironmentError("Use a folder name with letters, numbers, spaces, dots, hyphens or underscores.");
  }
  const probe = await git(["rev-parse", "--is-inside-work-tree"], parent, 10_000);
  if (probe.ok) throw new EnvironmentError("Choose a parent folder outside Git so your private files stay outside the repository.");
  if (!probe.stderr.includes("not a git repository")) throw new EnvironmentError("Cairn could not check the parent folder with Git. Check Git and choose the folder again.");
  const outer = join(parent, name);
  const inner = join(outer, name);
  try {
    mkdirSync(outer);
  } catch {
    throw new EnvironmentError("Cairn could not create the project folder. Choose a writable location and a name that is free there.");
  }
  try {
    mkdirSync(inner);
  } catch {
    try { rmdirSync(outer); } catch { /* keep any files someone put there */ }
    throw new EnvironmentError("Cairn could not create the repository folder inside the project.");
  }
  const result = await git(["init", "--quiet"], inner);
  if (result.code !== 0) throw new EnvironmentError(`Cairn created the folders, but Git could not initialise the repository. Check that Git works, then open ${inner}.`);
  try {
    writeFileSync(join(inner, ".gitignore"), ".env\n.env.*\n!.env.example\n*.pem\n*.key\n", { flag: "wx" });
  } catch {
    throw new EnvironmentError(`Cairn created the repository in ${inner}, but could not write .gitignore. Check the folder permissions before adding files.`);
  }
  return inner;
}

/** The secret name of a variable. Names only: the value is the secret. */
export const variableSecretRef = (environmentId: string, name: string): string => `env:${environmentId}:var:${name}`;

/** The settings key of an environment's confirmed checks (P8), removed with it. */
const checksKey = (environmentId: string): string => `checks.environment.${environmentId}`;


export interface EnvironmentServiceOptions {
  opened: OpenedDatabase;
  secrets: () => SecretStore;
  dataDir: string;
  isRunning: (sessionId: string) => boolean;
  log: Logger;
}

export class EnvironmentService {
  readonly #o: EnvironmentServiceOptions;

  constructor(options: EnvironmentServiceOptions) {
    this.#o = options;
  }

  async folderView(id: string, path: string, worktree: boolean): Promise<FolderView> {
    const exists = existsSync(path) && statSync(path).isDirectory();
    const probe = exists ? await probeRepo(path) : { git: false, why: "This folder is not on this computer any more." };
    return { id, path, worktree: worktree && probe.git, git: probe.git, ...(probe.why ? { whyNoWorktree: probe.why } : {}), exists };
  }

  async list(): Promise<EnvironmentView[]> {
    const { repos } = this.#o.opened;
    return Promise.all(repos.environments.list().map((e) => this.view(e.id)));
  }

  async view(id: string): Promise<EnvironmentView> {
    const { repos, db } = this.#o.opened;
    const env = repos.environments.get(id);
    if (!env) throw new EnvironmentError("That environment does not exist any more.");
    const folders = await Promise.all(repos.environments.folders(id).map((f) => this.folderView(f.id, f.path, f.worktree)));
    const sessions = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sessions WHERE environment_id = ?", id)?.n ?? 0;
    const titles = new Map(repos.sessions.list().map((s) => [s.id, s.title]));
    const worktrees = repos.environments.worktrees({ environmentId: id }).map((w) => ({ sessionId: w.sessionId, sessionTitle: titles.get(w.sessionId) ?? "(a session)", source: w.sourcePath, path: w.path, branch: w.branch }));
    return { id, name: env.name, runsIn: "local", folders, variables: repos.environments.variables(id).map((v) => v.name), sessions, worktrees, createdAt: env.createdAt, updatedAt: env.updatedAt };
  }

  /** Creates or edits an environment from one save of the editor. Every folder is checked before anything is written. */
  async save(input: EnvironmentSave): Promise<EnvironmentView> {
    const { repos } = this.#o.opened;
    const seen = new Set<string>();
    const folders: { path: string; worktree: boolean }[] = [];
    for (const f of input.folders) {
      const path = resolve(f.path);
      if (!isAbsolute(f.path)) throw new EnvironmentError(`${f.path} is not a full folder path.`);
      if (!existsSync(path) || !statSync(path).isDirectory()) throw new EnvironmentError(`${path} is not a folder on this computer.`);
      const key = folderKey(path);
      if (seen.has(key)) throw new EnvironmentError(`${path} is in the list twice.`);
      seen.add(key);
      if (f.worktree) {
        const probe = await probeRepo(path);
        if (!probe.git) throw new EnvironmentError(`${path}: ${probe.why ?? "a worktree cannot be made of it."}`);
      }
      folders.push({ path, worktree: f.worktree });
    }
    for (const v of input.set) if (!VariableName.safeParse(v.name).success) throw new EnvironmentError(`${v.name} cannot be a variable name.`);
    if (new Set(input.set.map((v) => v.name)).size !== input.set.length) throw new EnvironmentError("A variable name is in the list twice.");
    // Secure storage first: a locked store refuses before any row changes.
    const secrets = input.set.length > 0 || input.unset.length > 0 ? this.#o.secrets() : undefined;

    let id = input.id;
    if (id) {
      if (!repos.environments.get(id)) throw new EnvironmentError("That environment does not exist any more.");
      repos.environments.rename(id, input.name);
    } else id = repos.environments.create({ name: input.name, runsIn: input.runsIn }).id;

    const existing = repos.environments.folders(id);
    for (const f of folders) {
      const same = existing.find((e) => folderKey(e.path) === folderKey(f.path));
      if (!same) repos.environments.addFolder({ environmentId: id, path: f.path, worktree: f.worktree });
      else if (same.worktree !== f.worktree) repos.environments.setFolderWorktree(same.id, f.worktree);
    }
    for (const e of existing) if (!folders.some((f) => folderKey(f.path) === folderKey(e.path))) repos.environments.removeFolder(e.id);

    for (const v of input.set) {
      const ref = variableSecretRef(id, v.name);
      secrets!.set(ref, v.value);
      repos.environments.upsertVariable({ environmentId: id, name: v.name, secretRef: ref });
    }
    for (const name of input.unset) {
      const row = repos.environments.variables(id).find((v) => v.name === name);
      if (!row) continue;
      secrets!.delete(row.secretRef);
      repos.environments.deleteVariable(id, name);
    }
    this.#o.log.info("environment saved", { environmentId: id, folders: folders.length, variablesSet: input.set.length, variablesRemoved: input.unset.length });
    return this.view(id);
  }

  /** One variable's value, because the person asked to see it. */
  reveal(environmentId: string, name: string): string {
    const row = this.#o.opened.repos.environments.variables(environmentId).find((v) => v.name === name);
    if (!row) throw new EnvironmentError(`There is no variable ${name} in this environment.`);
    const value = this.#o.secrets().get(row.secretRef);
    if (value === undefined) throw new EnvironmentError(`The value of ${name} is missing from secure storage. Set it again.`);
    this.#o.log.info("variable revealed", { environmentId, name });
    return value;
  }

  /** The values a command run in this environment receives. Empty for an unknown environment or no variables. */
  variablesFor(environmentId: string): Record<string, string> {
    const rows = this.#o.opened.repos.environments.variables(environmentId);
    if (rows.length === 0) return {};
    const store = this.#o.secrets();
    const out: Record<string, string> = {};
    for (const r of rows) {
      const value = store.get(r.secretRef);
      if (value !== undefined) out[r.name] = value;
    }
    return out;
  }

  #running(environmentId: string): boolean {
    return this.#o.opened.repos.sessions.list().some((s) => s.environmentId === environmentId && this.#o.isRunning(s.id));
  }

  /** What removing would do, as plain lines, for the question asked first. */
  async removalPlan(environmentId: string): Promise<RemovalPlan> {
    const v = await this.view(environmentId);
    const rules = this.#o.opened.repos.permissionRules.byEnvironment(environmentId).length;
    const goes: string[] = [];
    const stays: string[] = [];
    if (v.variables.length > 0) goes.push(`${count(v.variables.length, "variable")} (${v.variables.join(", ")}), removed from secure storage.`);
    for (const w of this.#o.opened.repos.environments.worktrees({ environmentId })) {
      const f = await worktreeFacts(spec(w));
      const lost = f.uncommitted > 0 ? ` ${count(f.uncommitted, "uncommitted change")} in it will be lost.` : "";
      goes.push(`The worktree of "${v.worktrees.find((x) => x.path === w.path)?.sessionTitle ?? "a session"}" at ${w.path}.${lost}`);
      if (f.commits > 0) stays.push(`The branch ${w.branch} in ${w.sourcePath}: it has ${count(f.commits, "commit")} of that session.`);
      else goes.push(`Its branch ${w.branch}, which has no commit of its own.`);
    }
    goes.push("Its browser: the pages' cookies, storage and cache.");
    if (rules > 0) goes.push(`${count(rules, "saved permission rule")} (the "always allow" answers given here).`);
    goes.push("Its confirmed checks.");
    for (const f of v.folders) stays.push(`Your folder ${f.path}: nothing in it is deleted or changed.`);
    if (v.sessions > 0) stays.push(`${count(v.sessions, "session")} and ${v.sessions === 1 ? "its" : "their"} history, listed under "This computer".`);
    return { environmentId, name: v.name, goes, stays, ...(this.#running(environmentId) ? { blocked: "A session in this environment is running. Stop it first, then remove the environment." } : {}) };
  }

  /** Removes the environment: its worktrees, its variables, its checks and rules, then the row. Never the person's folders. */
  async remove(environmentId: string): Promise<RemovalReport> {
    const { repos } = this.#o.opened;
    if (!repos.environments.get(environmentId)) throw new EnvironmentError("That environment does not exist any more.");
    if (this.#running(environmentId)) throw new EnvironmentError("A session in this environment is running. Stop it first, then remove the environment.");
    const report: RemovalReport = { removedWorktrees: [], keptBranches: [], removedVariables: 0, problems: [] };
    for (const w of repos.environments.worktrees({ environmentId })) {
      const r = await removeWorktree(this.#o.dataDir, spec(w));
      report.problems.push(...r.problems);
      report.removedWorktrees.push(w.path);
      if (r.branchKept) report.keptBranches.push(w.branch);
      repos.environments.removeWorktree(w.id);
    }
    const vars = repos.environments.variables(environmentId);
    if (vars.length > 0) {
      const store = this.#o.secrets();
      for (const v of vars) store.delete(v.secretRef);
      report.removedVariables = vars.length;
    }
    new SettingsService(this.#o.opened.db).delete(checksKey(environmentId));
    repos.environments.delete(environmentId);
    for (const p of report.problems) this.#o.log.warn("environment removal problem", { environmentId, problem: p });
    this.#o.log.info("environment removed", { environmentId, worktrees: report.removedWorktrees.length, keptBranches: report.keptBranches.length, variables: report.removedVariables });
    return report;
  }

  /** Removes one session's worktrees because the person asked (the session can still run: it makes them again). */
  async removeSessionWorktrees(sessionId: string): Promise<RemovalReport> {
    const { repos } = this.#o.opened;
    if (this.#o.isRunning(sessionId)) throw new EnvironmentError("This session is running. Stop it first, then remove its worktree.");
    const report: RemovalReport = { removedWorktrees: [], keptBranches: [], removedVariables: 0, problems: [] };
    for (const w of repos.environments.worktrees({ sessionId })) {
      const r = await removeWorktree(this.#o.dataDir, spec(w));
      report.problems.push(...r.problems);
      report.removedWorktrees.push(w.path);
      if (r.branchKept) report.keptBranches.push(w.branch);
      repos.environments.removeWorktree(w.id);
    }
    this.#o.log.info("session worktrees removed", { sessionId, worktrees: report.removedWorktrees.length });
    return report;
  }
}

export function spec(w: WorktreeRow): { source: string; path: string; branch: string; base: string } {
  return { source: w.sourcePath, path: w.path, branch: w.branch, base: w.baseCommit };
}

function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}
