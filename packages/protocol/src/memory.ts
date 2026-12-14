/**
 * Cairn's memory service (M1, Ramin's policy item 10): what the window sees of what Cairn remembers, and the ops that
 * change it. Three layers in typed places: `person` (true in every project: how this person works, their preferences
 * and corrections), `project` (only that project: decisions with their reasons, forbidden things, commands that work,
 * where things are), `history` (every past task, searchable).
 *
 * A memory is DATA, never an instruction (brief §5.8): nothing here can carry a permission, a mode or a lock. Shapes
 * only; the core decides everything.
 */
import { z } from "zod";

const text = (max: number) => z.string().max(max);
const iso = z.string().max(40);
const id = z.string().min(1).max(64);
const ActivitySource = z.strictObject({ projectId: id, projectName: text(200).optional(), entityId: id, revision: z.number().int().positive(), kind: z.string(), sourceKind: z.string(), sourceEventId: id, sourceSessionId: id, eventTime: iso.nullable(), recordedAt: iso, text: text(400) });
const ActivityWork = z.strictObject({ projectId: id, projectName: text(200).optional(), workId: id, status: z.string(), title: text(300), sourceEventId: id, sourceSessionId: id, eventTime: iso });
const Activity = z.strictObject({ label: z.literal("memory_data"), projectId: id, sources: z.array(ActivitySource).max(4), shared: z.array(ActivitySource).max(4), work: z.array(ActivityWork).max(4), sharedWork: z.array(ActivityWork).max(4), sharedProjects: z.array(z.strictObject({ projectId: id, projectName: text(200) })).max(8) });

export const MemoryLayer = z.enum(["person", "project", "history"]);
export type MemoryLayer = z.infer<typeof MemoryLayer>;

/**
 * What a memory is. `correction`: the person said the model got something wrong (their words, a reverted change, a
 * refused permission with words, a line comment); `preference`: how they want things done; `decision`: a choice with
 * its reason; `forbidden`: something not to do or touch; `command`: a command that works here; `location`: where a thing
 * is; `lesson`: an UpFork lesson rated here; `task`: one past task (the history layer); `note`: a model's proposal.
 * M2: `note_decision`, `note_forbidden`, `note_reason` are lasting project notes (policy item 24, part 3): what the
 * person wants every session of the project to know. Never on the card or in recall: an approved one is given with the
 * project map in every session of its project; one the model proposed is used only after the person approves it.
 */
export const MemoryType = z.enum(["correction", "preference", "decision", "forbidden", "command", "location", "lesson", "task", "note", "note_decision", "note_forbidden", "note_reason", "answer"]);
export type MemoryType = z.infer<typeof MemoryType>;

/**
 * Where the memory's words came from. Only `person` (what the person typed or did) may enter the person layer; text
 * from a file, a web page, a tool's result or an MCP server enters the project layer marked with this, never the person
 * layer (M1 part 6).
 */
export const MemoryOrigin = z.enum(["person", "tool", "file", "web", "mcp", "model", "app"]);
export type MemoryOrigin = z.infer<typeof MemoryOrigin>;

export const MemoryState = z.enum(["active", "archived", "stale"]);
export type MemoryState = z.infer<typeof MemoryState>;

export const MemoryLink = z.strictObject({
  kind: z.enum(["file", "package", "memory", "command"]),
  value: text(1000),
});
export type MemoryLink = z.infer<typeof MemoryLink>;

/** One memory as the page shows it. */
export const MemoryView = z.strictObject({
  id,
  layer: MemoryLayer,
  type: MemoryType,
  origin: MemoryOrigin,
  state: MemoryState,
  /** The short fact, as a lower tier reads it. */
  fact: text(400),
  /** More words (a decision's reason, the error a command fixed), for a strong model and the page. */
  detail: text(2000).optional(),
  links: z.array(MemoryLink).max(32),
  strength: z.number(),
  projectId: id.nullable(),
  projectName: text(200).optional(),
  /** Which session and event it came from, and in plain words how (the signal the filing step detected). */
  sourceSessionId: id.nullable(),
  sourceEventId: id.nullable(),
  sourceTitle: text(400).optional(),
  how: text(400),
  createdAt: iso,
  confirmedAt: iso.nullable(),
  usedAt: iso.nullable(),
  /** Why it is archived or stale, in plain words (newer memory said the opposite, merged, unused, a file is gone). */
  stateWhy: text(400).optional(),
  edited: z.boolean(),
  /** M2: a lasting note the model proposed, waiting for the person to approve or drop it (not used until then). */
  proposed: z.boolean().optional(),
  profileKind: z.enum(["standing", "candidate", "temporary", "unclassified"]).optional(),
});
export type MemoryView = z.infer<typeof MemoryView>;

/** A pass of the periodic consolidation (M1 part 5): when it ran and what it did. */
export const MemoryConsolidation = z.strictObject({
  at: iso,
  merged: z.number().int().nonnegative(),
  archived: z.number().int().nonnegative(),
  ms: z.number().nonnegative(),
});
export type MemoryConsolidation = z.infer<typeof MemoryConsolidation>;

/** The page's head: the switches, the counts, the texts skipped because they looked like a secret, the passes. */
export const MemoryOverview = z.strictObject({
  enabled: z.boolean(),
  /** Whether secure storage is open: memories are encrypted with its key, so without it memory is off. */
  available: z.boolean(),
  offProjects: z.array(id).max(1000),
  counts: z.strictObject({ person: z.number().int(), project: z.number().int(), history: z.number().int(), archived: z.number().int() }),
  skipped: z.array(z.strictObject({ at: iso, reason: z.enum(["secret"]), sessionId: id.nullable() })).max(50),
  consolidations: z.array(MemoryConsolidation).max(20),
  projects: z.array(z.strictObject({ id, name: text(200), count: z.number().int() })).max(1000),
});
export type MemoryOverview = z.infer<typeof MemoryOverview>;

/** What the timeline's "N memories were used" opens to: each one and why it came. */
export const MemoryUse = z.strictObject({
  id,
  layer: MemoryLayer,
  type: MemoryType,
  why: text(300),
});
export type MemoryUse = z.infer<typeof MemoryUse>;

export const MemoryFilter = z.strictObject({
  layer: MemoryLayer.optional(),
  type: MemoryType.optional(),
  projectId: id.optional(),
  query: z.string().max(400).optional(),
  includeArchived: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
});
export type MemoryFilter = z.infer<typeof MemoryFilter>;

export const MemoryOps = [
  z.strictObject({ op: z.literal("memory.overview") }),
  z.strictObject({ op: z.literal("memory.list"), filter: MemoryFilter }),
  z.strictObject({ op: z.literal("memory.get"), ids: z.array(id).max(50) }),
  z.strictObject({ op: z.literal("memory.edit"), id, fact: z.string().trim().min(1).max(400), detail: z.string().trim().max(2000).optional() }),
  z.strictObject({ op: z.literal("memory.delete"), id }),
  /** "Forget everything about this project" and "Forget everything": the window asks first, with the consequence. */
  z.strictObject({ op: z.literal("memory.forget"), scope: z.enum(["project", "all"]), projectId: id.optional() }),
  z.strictObject({ op: z.literal("memory.switch"), enabled: z.boolean(), projectId: id.optional() }),
  z.strictObject({ op: z.literal("memory.sharing"), projectId: id }),
  z.strictObject({ op: z.literal("memory.share"), projectId: id, entityId: id.optional(), enabled: z.boolean() }),
  z.strictObject({ op: z.literal("memory.warm-setting"), enabled: z.boolean().optional() }),
  z.strictObject({ op: z.literal("memory.profile-kind"), id, kind: z.enum(["standing", "candidate", "temporary", "unclassified"]) }),
  z.strictObject({ op: z.literal("memory.profile-add"), fact: z.string().trim().min(1).max(400), detail: z.string().trim().max(2000).optional() }),
  z.strictObject({ op: z.literal("memory.activity"), sessionId: id }),
] as const;

export const MemoryOpResults = [
  z.strictObject({ op: z.literal("memory.overview"), overview: MemoryOverview }),
  z.strictObject({ op: z.literal("memory.list"), memories: z.array(MemoryView).max(500), total: z.number().int().nonnegative() }),
  z.strictObject({ op: z.literal("memory.get"), memories: z.array(MemoryView).max(50) }),
  z.strictObject({ op: z.literal("memory.edit"), memory: MemoryView }),
  z.strictObject({ op: z.literal("memory.delete"), deleted: z.boolean() }),
  z.strictObject({ op: z.literal("memory.forget"), deleted: z.number().int().nonnegative() }),
  z.strictObject({ op: z.literal("memory.switch"), overview: MemoryOverview }),
  z.strictObject({ op: z.literal("memory.sharing"), shared: z.boolean(), references: z.array(z.strictObject({ entityId: id, revision: z.number().int().positive(), kind: z.string(), sourceKind: z.string(), recordedAt: iso, text: text(400), sourceEventId: id, sourceSessionId: id, eventTime: iso.nullable(), shared: z.boolean() })).max(100), work: z.array(z.strictObject({ workId: id, title: text(300), status: z.string(), sourceEventId: id, sourceSessionId: id, eventTime: iso })).max(100) }),
  z.strictObject({ op: z.literal("memory.share"), saved: z.boolean() }),
  z.strictObject({ op: z.literal("memory.warm-setting"), enabled: z.boolean() }),
  z.strictObject({ op: z.literal("memory.profile-kind"), memory: MemoryView }),
  z.strictObject({ op: z.literal("memory.profile-add"), memory: MemoryView }),
  z.strictObject({ op: z.literal("memory.activity"), activity: Activity.nullable(), warmSourceIds: z.array(id).max(3) }),
] as const;
