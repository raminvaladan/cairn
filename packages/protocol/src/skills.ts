/**
 * Skills and the architecture gate (brief §8, §12 P13). What the window sees of the installed skills (name, where
 * each came from, on or off), of a folder before it is installed (its files and the warning), and of the architecture
 * gate of an environment: the questionnaire (read from a data file), the model's comparison, the challenge pass, the
 * person's decision.
 *
 * A skill is text for the model and nothing more (U6): nothing here can carry a permission, a mode or a rule.
 */
import { z } from "zod";
import { EventEnvelope } from "./events.js";

const path = z.string().min(1).max(4096);
const sessionId = z.string().min(1).max(64);
/** A skill's name, as the open format writes it: lowercase letters, digits and hyphens, at most 64 characters. */
export const SkillName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/, "not a skill name");

export const SkillView = z.strictObject({
  name: SkillName,
  description: z.string().max(1024),
  /** `bundled`: shipped with Cairn Code and approved; `installed`: added by the person from a folder. */
  origin: z.enum(["bundled", "installed"]),
  /** Where it came from: "Cairn Code" for a bundled one, the folder it was installed from for the others. */
  from: z.string().max(4096),
  enabled: z.boolean(),
  /** The files beside SKILL.md, relative, forward slashes. */
  files: z.array(z.string().max(4096)).max(500),
  /** SHA-256 of the SKILL.md bytes as they are on disk. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  installedAt: z.string().max(40).optional(),
});
export type SkillView = z.infer<typeof SkillView>;

/** A folder read before it is installed: what it is, what it holds, and what the person should know first. */
export const SkillPreview = z.strictObject({
  folder: path,
  name: SkillName,
  description: z.string().max(1024),
  files: z.array(z.string().max(4096)).max(500),
  bytes: z.number().int().nonnegative(),
  /** The start of the body, for the person to read before adding it. */
  body: z.string().max(20_000),
  /** Plain-words warnings: what a skill is and is not, and anything in this one worth a second look. */
  warnings: z.array(z.string().max(1000)).max(32),
  /** A skill of that name is already installed (installing replaces it) or bundled (cannot be replaced). */
  clash: z.enum(["none", "installed", "bundled"]),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type SkillPreview = z.infer<typeof SkillPreview>;

/** One question of the architecture questionnaire, as the data file writes it. */
export const ArchitectureQuestion = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  text: z.string().min(1).max(1000),
  kind: z.enum(["choice", "text"]),
  /** For `choice`: the answers to pick from; an `assumption` is what Cairn assumes when that one is picked. */
  options: z.array(z.strictObject({ label: z.string().min(1).max(200), assumption: z.string().max(2000).optional() })).max(16).optional(),
  /** For `choice`: also offer a free answer ("Something else"). */
  other: z.boolean().optional(),
  placeholder: z.string().max(400).optional(),
  help: z.string().max(1000).optional(),
});
export type ArchitectureQuestion = z.infer<typeof ArchitectureQuestion>;

export const ArchitectureQuestions = z.strictObject({
  version: z.literal(1),
  questions: z.array(ArchitectureQuestion).min(1).max(64),
});
export type ArchitectureQuestions = z.infer<typeof ArchitectureQuestions>;

export const ArchitectureRecord = z.strictObject({
  outcome: z.enum(["decided", "skipped"]),
  chosen: z.string().max(200).optional(),
  path: z.string().max(4096).optional(),
  at: z.string().max(40),
  sessionId: z.string().max(64).optional(),
});
export type ArchitectureRecord = z.infer<typeof ArchitectureRecord>;

/** Where an environment stands with the gate. `gated`: its folder is new and empty and nothing is recorded yet. */
export const ArchitectureState = z.strictObject({
  environmentId: z.string().max(64),
  folder: z.string().max(4096).nullable(),
  isNew: z.boolean(),
  gated: z.boolean(),
  record: ArchitectureRecord.nullable(),
  /** Where this session is in the steps (read from its log). */
  step: z.enum(["questions", "options", "challenge", "confirm", "done"]),
});
export type ArchitectureState = z.infer<typeof ArchitectureState>;

export const SkillOps = [
  z.strictObject({ op: z.literal("skills.list") }),
  z.strictObject({ op: z.literal("skills.detail"), name: SkillName }),
  z.strictObject({ op: z.literal("skills.inspect"), folder: path }),
  z.strictObject({ op: z.literal("skills.install"), folder: path, sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.strictObject({ op: z.literal("skills.enable"), name: SkillName, enabled: z.boolean() }),
  z.strictObject({ op: z.literal("skills.remove"), name: SkillName }),
  z.strictObject({ op: z.literal("architecture.state"), sessionId }),
  z.strictObject({ op: z.literal("architecture.questions") }),
  z.strictObject({ op: z.literal("architecture.answer"), sessionId, answers: z.array(z.strictObject({ id: z.string().min(1).max(64), answer: z.string().trim().min(1).max(4000) })).min(1).max(64) }),
  z.strictObject({ op: z.literal("architecture.propose"), sessionId }),
  z.strictObject({ op: z.literal("architecture.challenge"), sessionId }),
  z.strictObject({ op: z.literal("architecture.confirm"), sessionId, chosen: z.string().trim().min(1).max(200) }),
  z.strictObject({ op: z.literal("architecture.skip"), sessionId }),
] as const;

const eventList = z.array(EventEnvelope).max(10_000);

export const SkillOpResults = [
  z.strictObject({ op: z.literal("skills.list"), skills: z.array(SkillView).max(1000) }),
  z.strictObject({ op: z.literal("skills.detail"), name: SkillName, body: z.string().max(20_000) }),
  z.strictObject({ op: z.literal("skills.inspect"), preview: SkillPreview }),
  z.strictObject({ op: z.literal("skills.install"), skills: z.array(SkillView).max(1000) }),
  z.strictObject({ op: z.literal("skills.enable"), skills: z.array(SkillView).max(1000) }),
  z.strictObject({ op: z.literal("skills.remove"), skills: z.array(SkillView).max(1000) }),
  z.strictObject({ op: z.literal("architecture.state"), state: ArchitectureState }),
  z.strictObject({ op: z.literal("architecture.questions"), questions: z.array(ArchitectureQuestion).max(64) }),
  z.strictObject({ op: z.literal("architecture.answer"), events: eventList, state: ArchitectureState }),
  z.strictObject({ op: z.literal("architecture.propose"), events: eventList, state: ArchitectureState, accepted: z.boolean(), reason: z.string().max(2000).optional() }),
  z.strictObject({ op: z.literal("architecture.challenge"), events: eventList, state: ArchitectureState }),
  z.strictObject({ op: z.literal("architecture.confirm"), events: eventList, state: ArchitectureState }),
  z.strictObject({ op: z.literal("architecture.skip"), events: eventList, state: ArchitectureState }),
] as const;
