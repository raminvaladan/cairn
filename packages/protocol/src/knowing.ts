/**
 * Knowing the project (M2, Ramin's policy item 24): what the window sees of what Cairn knows about a project (its map,
 * its symbol index, its lasting notes), and the ops that change it. A model spends much of a task finding out what is
 * already there; the app keeps that knowledge, by code, so the model does not rediscover it each time.
 *
 * Everything here is DATA, never an instruction (brief §5.8): the map, an outline, a summary, a fact sheet and a note
 * reach the model in marked data blocks; nothing here can carry a permission, a mode or a lock. Shapes only.
 */
import { z } from "zod";
import { MemoryView } from "./memory.js";

const text = (max: number) => z.string().max(max);
const iso = z.string().max(40);
const id = z.string().min(1).max(64);

/** Why Cairn knows nothing here: the master switch, this project's switch, or secure storage locked. */
export const KnowOff = z.enum(["off", "project_off", "unavailable"]);
export type KnowOff = z.infer<typeof KnowOff>;

/** The kinds of a lasting project note (an M1 memory of type `note_<kind>`). */
export const NoteKind = z.enum(["decision", "forbidden", "reason"]);
export type NoteKind = z.infer<typeof NoteKind>;

/** The index's state for one project, as the page shows it. */
export const KnowIndexState = z.strictObject({
  files: z.number().int().nonnegative(),
  symbols: z.number().int().nonnegative(),
  /** Files by language; `other` is everything the index has no parser for (its outline is said to be unavailable). */
  languages: z.array(z.strictObject({ lang: text(40), files: z.number().int().nonnegative() })).max(40),
  indexedAt: iso.nullable(),
  /** How long the last update took, and whether it ran in its own worker thread or in the core (a fallback). */
  ms: z.number().int().nonnegative().nullable(),
  how: z.enum(["worker", "in-process"]).nullable(),
  building: z.boolean(),
  /** Files left out: the project ignores them, they are build output or dependencies, or the secret scanner flagged them. */
  skipped: z.strictObject({ ignored: z.number().int().nonnegative(), secret: z.number().int().nonnegative(), large: z.number().int().nonnegative() }),
});
export type KnowIndexState = z.infer<typeof KnowIndexState>;

export const KnowProject = z.strictObject({
  id,
  name: text(200),
  folder: text(4096).optional(),
  /** The map as the strongest tier reads it, or null before the first task in this project. */
  map: text(20_000).nullable(),
  mapAt: iso.nullable(),
  index: KnowIndexState,
});
export type KnowProject = z.infer<typeof KnowProject>;

export const KnowOverview = z.strictObject({
  enabled: z.boolean(),
  available: z.boolean(),
  offProjects: z.array(id).max(1000),
  projects: z.array(z.strictObject({ id, name: text(200) })).max(1000),
  project: KnowProject.optional(),
  /** This project's lasting notes: approved, and proposed by the model (waiting for the person). */
  notes: z.array(MemoryView).max(200),
});
export type KnowOverview = z.infer<typeof KnowOverview>;

export const KnowingOps = [
  z.strictObject({ op: z.literal("knowing.overview"), projectId: id.optional() }),
  z.strictObject({ op: z.literal("knowing.rebuild"), projectId: id }),
  z.strictObject({ op: z.literal("knowing.switch"), enabled: z.boolean(), projectId: id.optional() }),
  z.strictObject({ op: z.literal("knowing.note.add"), projectId: id, kind: NoteKind, fact: z.string().trim().min(2).max(400), detail: z.string().trim().max(2000).optional() }),
  z.strictObject({ op: z.literal("knowing.note.approve"), id }),
  z.strictObject({ op: z.literal("knowing.note.drop"), id }),
] as const;

export const KnowingOpResults = [
  z.strictObject({ op: z.literal("knowing.overview"), overview: KnowOverview }),
  z.strictObject({ op: z.literal("knowing.rebuild"), overview: KnowOverview }),
  z.strictObject({ op: z.literal("knowing.switch"), overview: KnowOverview }),
  z.strictObject({ op: z.literal("knowing.note.add"), overview: KnowOverview }),
  z.strictObject({ op: z.literal("knowing.note.approve"), overview: KnowOverview }),
  z.strictObject({ op: z.literal("knowing.note.drop"), overview: KnowOverview }),
] as const;
