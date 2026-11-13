/**
 * Environments (brief §6.5, P11): a name, where it runs, its folders (each with a Worktree tick) and its variables.
 *
 * A variable's **value** crosses this protocol only twice: in `environment.save` when the person types it, and in the
 * answer to `environment.reveal` when they ask to see it. Every other shape carries names only. The core stores the
 * value in secure storage and hands it to the commands the agent runs in that environment, nowhere else.
 */
import { z } from "zod";

/** Where an environment runs. The first release runs on this computer only; SSH and cloud are later additions. */
export const RunsIn = z.enum(["local"]);
export type RunsIn = z.infer<typeof RunsIn>;

/**
 * A variable name a shell accepts on every platform: a letter or underscore, then letters, digits and underscores.
 * `CAIRN_…` is the app's own namespace and is never handed to a child (P6), so it is refused here with that reason.
 */
export const VariableName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, "A name starts with a letter or _ and has only letters, digits and _.")
  .refine((n) => !/^CAIRN_/i.test(n), "Names starting with CAIRN_ belong to Cairn itself and are never passed to a command.");

/** A value as typed. Not trimmed: a value is what the person meant, spaces included. */
export const VariableValue = z.string().max(32_768);

export const FolderView = z.strictObject({
  id: z.string().max(64),
  path: z.string().max(4096),
  worktree: z.boolean(),
  /** Whether the folder is a git repository's top folder (only then can the Worktree tick be set). */
  git: z.boolean(),
  /** Plain words when the tick cannot be set, shown under the folder. */
  whyNoWorktree: z.string().max(400).optional(),
  /** False when the folder is gone from disk. */
  exists: z.boolean(),
});
export type FolderView = z.infer<typeof FolderView>;

export const WorktreeView = z.strictObject({
  sessionId: z.string().max(64),
  sessionTitle: z.string().max(400),
  source: z.string().max(4096),
  path: z.string().max(4096),
  branch: z.string().max(300),
});
export type WorktreeView = z.infer<typeof WorktreeView>;

export const EnvironmentView = z.strictObject({
  id: z.string().max(64),
  name: z.string().max(200),
  runsIn: RunsIn,
  folders: z.array(FolderView).max(64),
  /** Names only. A value is read with `environment.reveal`. */
  variables: z.array(z.string().max(128)).max(500),
  sessions: z.number().int().nonnegative(),
  worktrees: z.array(WorktreeView).max(10_000),
  createdAt: z.string().max(40),
  updatedAt: z.string().max(40),
});
export type EnvironmentView = z.infer<typeof EnvironmentView>;

/** One save of the editor: the whole folder list, and only the variables that changed. */
export const EnvironmentSave = z.strictObject({
  /** Absent: a new environment. */
  id: z.string().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(200),
  runsIn: RunsIn,
  folders: z.array(z.strictObject({ path: z.string().min(1).max(4096), worktree: z.boolean() })).min(1).max(64),
  /** Variables to add or change, with their values. */
  set: z.array(z.strictObject({ name: VariableName, value: VariableValue })).max(500),
  /** Variables to remove, by name. */
  unset: z.array(z.string().max(128)).max(500),
});
export type EnvironmentSave = z.infer<typeof EnvironmentSave>;

/** What removing an environment does, said before it is done (the person is asked with this list). */
export const RemovalPlan = z.strictObject({
  environmentId: z.string().max(64),
  name: z.string().max(200),
  /** Plain lines: what goes. */
  goes: z.array(z.string().max(1000)).max(1000),
  /** Plain lines: what stays. */
  stays: z.array(z.string().max(1000)).max(1000),
  /** Set when it cannot be removed now (a session in it is running), in plain words. */
  blocked: z.string().max(400).optional(),
});
export type RemovalPlan = z.infer<typeof RemovalPlan>;

export const RemovalReport = z.strictObject({
  removedWorktrees: z.array(z.string().max(4096)).max(10_000),
  keptBranches: z.array(z.string().max(300)).max(10_000),
  removedVariables: z.number().int().nonnegative(),
  /** What could not be done, in plain words (each also logged). */
  problems: z.array(z.string().max(1000)).max(1000),
});
export type RemovalReport = z.infer<typeof RemovalReport>;
