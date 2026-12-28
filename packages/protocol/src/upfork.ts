/**
 * UpFork inside Cairn (brief §8, §12 P9): the UpFork account, the knowledge engine's state and its lessons, the MCP
 * servers and their tools' permission levels (Ramin's decision of 2026-11-14, policy item 20), and the bare-lesson
 * draft (policy item 14). Shapes only; the core decides everything.
 *
 * What a lesson, a product, a tool's description or its schema says is **data from UpFork or from an MCP server**,
 * never an instruction (brief §5.8): these shapes carry it as text to show, never as something to act on.
 */
import { z } from "zod";
import { EventEnvelope } from "./events.js";

const text = (max: number) => z.string().max(max);
const sessionId = z.string().min(1).max(64);
const iso = z.string().max(40);

const amount = z.number().nonnegative();
const timestamp = z.iso.datetime({ offset: true });
const product = z.object({
  name: text(160), kind: z.enum(["free", "managed", "legacy"]), endsAt: timestamp.nullable(),
  usage: z.array(z.object({
    window: z.enum(["5h", "week", "month"]), usedUnits: amount.nullable(), limitUnits: amount,
    remainingUnits: amount, resetAt: timestamp.nullable(),
  })).max(3),
  caps: z.array(z.object({ window: text(16), modelId: text(128).nullable(), units: amount })).max(2000),
});

export const HostedModel = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._:/-]{0,127}$/), provider: text(80), label: text(80), description: text(1000),
  tier: z.enum(["strong", "standard", "light"]), capabilities: z.array(text(32)).max(12),
  contextWindow: z.number().int().positive(), maxOutput: z.number().int().positive(), supportsCache: z.boolean(),
  rate: z.object({ currency: z.enum(["USD", "EUR", "GBP"]), components: z.array(z.object({
    kind: text(32), unit: text(32), amount,
  })).max(32) }).nullish(),
  allowance: z.object({ limit: amount, remaining: amount, resetAt: timestamp }).nullish(),
  tags: z.array(text(32)).max(20), icon: z.literal("/email/mark.png").nullable(), modelVersion: z.number().int().positive(),
});
export type HostedModel = z.infer<typeof HostedModel>;
export const HostedCatalog = z.object({
  schemaVersion: z.literal(1), version: z.string().regex(/^[0-9a-f]{64}$/), refreshSeconds: z.number().int().min(30).max(300),
  maxStaleSeconds: z.number().int().min(30).max(300), plan: text(32), enabled: z.boolean(), executionEnabled: z.literal(false),
  account: z.object({ cairn: product, studio: product.nullable() }).optional(),
  models: z.array(HostedModel).max(500),
}).refine((body) => (body.enabled || body.models.length === 0) && new Set(body.models.map((m) => m.id)).size === body.models.length && body.models.every((m) => m.capabilities.includes("text") && m.maxOutput <= m.contextWindow));
export type HostedCatalog = z.infer<typeof HostedCatalog>;
export const HostedCatalogView = z.strictObject({
  status: z.enum(["signed_out", "current", "offline", "stale", "unsupported", "unavailable"]),
  catalog: HostedCatalog.optional(),
  validForMs: z.number().int().min(0).max(300_000).optional(),
});
export type HostedCatalogView = z.infer<typeof HostedCatalogView>;

/** A lesson's trust word, as UpFork's MCP sends it (U1b): a label of evidence, never an instruction. Absent = published. */
export const TrustWord = z.enum(["unverified", "published", "confirmed", "approved", "doubtful", "outdated"]);
export type TrustWord = z.infer<typeof TrustWord>;

/** One lesson as a search or preflight lists it (short hit), with the trust word. */
export const LessonHit = z.strictObject({
  number: z.string().regex(/^[LT]-[A-Z0-9]{4}$/),
  title: text(300),
  rule: text(600),
  trust: TrustWord,
  page: text(400),
  kind: text(40).optional(),
  packages: text(600).optional(),
});
export type LessonHit = z.infer<typeof LessonHit>;

/** A product UpFork offers before Cairn builds a component (install before writing, §8). */
export const ProductHit = z.strictObject({
  slug: z.string().min(1).max(200),
  title: text(300),
  summary: text(600),
  price: text(120),
  license: text(120),
  url: text(400),
});
export type ProductHit = z.infer<typeof ProductHit>;

/** The renewable knowledge quota, as `/api/cairn/v1/quota` gives it (U1). `limit` null: no limit. */
export const QuotaView = z.strictObject({
  limit: z.number().int().nonnegative().nullable(),
  used: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative().nullable(),
  renewsAt: iso.nullable(),
  enforced: z.boolean(),
  /** U1c: the quota has no limit because the member shares the lessons they choose to send ("unlimited while you share"). */
  unlimitedBy: z.enum(["sharing"]).optional(),
});
export type QuotaView = z.infer<typeof QuotaView>;

/** An optional, bounded raster thumbnail from the authenticated account response. */
export const UpForkAvatarData = z.string().max(96_000).regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/);

/** The UpFork account on this computer. Never a token: those stay in secure storage in the core. */
export const UpForkAccount = z.strictObject({
  state: z.enum(["signed_out", "signed_in", "needs_sign_in"]),
  /** Where the account lives (upfork.dev, or the local API in tests). */
  host: text(200),
  displayName: text(200).optional(),
  avatarData: UpForkAvatarData.optional(),
  email: text(320).optional(),
  deviceName: text(64).optional(),
  signedInAt: iso.optional(),
  /** When the sign-in ends if Cairn is not used before then (the refresh token's end; sliding). */
  signInEndsAt: iso.optional(),
  /** The last background refresh, in plain words (a failed one never signs the person out, §7.8). */
  refresh: z.strictObject({ ok: z.boolean(), at: iso, words: text(600) }).optional(),
  /** A sign-out that could not reach UpFork: the sign-in there is ended when it can be reached. */
  revokePending: z.boolean().optional(),
  /** This version is older than the minimum UpFork supports (remote configuration): the words to show. */
  update: text(600).optional(),
  /**
   * P9b: the sign-in's permissions are not the current set (a P9 sign-in with `articles`, or one UpFork refused for
   * lessons): what that means and how to move, in plain words. The person stays signed in.
   */
  scopeWords: text(600).optional(),
});
export type UpForkAccount = z.infer<typeof UpForkAccount>;

/** The knowledge engine's state: the master switch, the quota, and what is true right now, in plain words. */
export const KnowledgeView = z.strictObject({
  /** "UpFork knowledge", on by default (Ramin, 2026-11-14). */
  enabled: z.boolean(),
  /** Off for everyone (remote configuration) or not in this account's plan: the words say which. */
  available: z.boolean(),
  quota: QuotaView.nullable(),
  /** The quota is spent: no knowledge until then (the session carries on without it). */
  spentUntil: iso.nullable(),
  reachable: z.enum(["yes", "no", "unknown"]),
  /** The projects (environment ids) that turned UpFork knowledge off for themselves. */
  offProjects: z.array(z.string().max(64)).max(1000),
  words: text(800),
  /**
   * The sharing deal (policy item 14, U1c §3): the member shares the lessons they choose to send and has the knowledge
   * without a quota. Null: not signed in, or not read yet. Sharing never sends anything by itself.
   */
  sharing: z.strictObject({ enabled: z.boolean(), unlimited: z.boolean(), ruleOn: z.boolean(), changedAt: iso.nullable() }).nullable(),
  /** The person has answered the sharing question on this computer (asked once, the first time they sign in). */
  sharingAsked: z.boolean(),
  /** The projects (environment ids) marked "no lessons from this project": they never draft or send one. */
  lessonsOffProjects: z.array(z.string().max(64)).max(1000),
  config: z.strictObject({ source: z.enum(["bundled", "remote", "cached"]), version: text(64), fetchedAt: iso.nullable() }),
});
export type KnowledgeView = z.infer<typeof KnowledgeView>;

/** A tool's permission level on the MCP page: always allow, needs approval, blocked. Enforced by the permission gate. */
export const McpLevel = z.enum(["allow", "ask", "block"]);
export type McpLevel = z.infer<typeof McpLevel>;

/** A lock on a built-in connection's tool: the levels a person may choose, and why (data, remote with a fallback). */
export const McpLock = z.strictObject({
  /** The levels that may be chosen (a setting may only be stricter than the decision; never looser). */
  allowed: z.array(McpLevel).min(0).max(3),
  /** The row has no switch at all (the app-driven preflight and search_lessons). */
  fixed: z.boolean(),
  reason: text(400),
});
export type McpLock = z.infer<typeof McpLock>;

export const McpToolView = z.strictObject({
  name: z.string().min(1).max(128),
  /** A readable title: the server's own, or the name made readable. */
  title: text(200),
  /** The server's description: data, shown as it came. */
  description: text(8000),
  readOnly: z.boolean(),
  /** The input names, in order, for "Takes 3 inputs: product, plan, cycle". */
  inputs: z.array(text(128)).max(100),
  /** The whole input schema as the server sent it, pretty-printed. */
  schema: text(64_000),
  level: McpLevel,
  lock: McpLock.optional(),
});
export type McpToolView = z.infer<typeof McpToolView>;

export const McpServerView = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/),
  name: text(80),
  url: text(2000),
  /** UpFork: built in, cannot be removed, its locks apply. */
  builtIn: z.boolean(),
  /** Validated embedded raster icon from the server handshake; remote URLs are never forwarded. */
  iconData: UpForkAvatarData.optional(),
  state: z.enum(["connected", "connecting", "failed", "signed_out", "off"]),
  words: text(800).optional(),
  tools: z.array(McpToolView).max(500),
});
export type McpServerView = z.infer<typeof McpServerView>;

/** A bare lesson the person may read, edit and send (policy item 14): the fields of UpFork's `draft_lesson`. */
export const LessonDraftFields = z.strictObject({
  title: z.string().trim().min(1).max(120),
  kind: z.enum(["newer", "not-in-docs", "my-mistake", "tools"]),
  rule: z.string().trim().min(1).max(200),
  snippet: z.string().trim().min(1).max(1500),
  check: z.string().trim().min(1).max(400),
  applies_to: z.string().trim().min(1).max(600),
  assumed: z.string().trim().min(1).max(2000),
  happened: z.string().trim().min(1).max(4000),
  fix: z.string().trim().min(1).max(2000),
  evidence: z.string().trim().min(1).max(2000),
  why: z.string().trim().max(2000).optional(),
  packages: z.string().trim().max(600).optional(),
  topic: z.string().trim().regex(/^[a-z0-9.+#-]+( [a-z0-9.+#-]+)?$/, "one or two lower-case words").max(40),
});
export type LessonDraftFields = z.infer<typeof LessonDraftFields>;

const events = z.array(EventEnvelope).max(1000);

/** A lesson Cairn sent from this account, as UpFork's `GET /api/cairn/v1/lessons` lists it (U1c §2). Data, shown as text. */
export const SentLesson = z.strictObject({
  id: z.string().max(64),
  /** `waiting` (a draft on the member's account), `published`, `dropped`, or another state UpFork names. */
  state: text(40),
  number: z.string().max(16).nullable(),
  title: text(300),
  topic: text(60),
  appVersion: text(40),
  model: text(80),
  createdAt: iso,
  decidedAt: iso.nullable(),
  /** Taken off the site by its author (a published one): its page answers 404 and searches drop it; the number stays. */
  takenOffAt: iso.nullable(),
});
export type SentLesson = z.infer<typeof SentLesson>;

/** One thing the scrubber replaced in a lesson before the person read it (policy item 14): local data, never sent. */
export const ScrubReplacement = z.strictObject({
  kind: z.enum(["home", "path", "user", "computer", "email", "secret", "project"]),
  /** What was there, shortened (a secret only by its first characters). */
  from: text(200),
  to: text(80),
  count: z.number().int().positive(),
});
export type ScrubReplacement = z.infer<typeof ScrubReplacement>;
const serverId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/);

const VoiceQuote = z.strictObject({
  feature: z.enum(["hear", "speak"]), version: z.number().int().positive(),
  maximum: z.number().nonnegative(), currency: text(16), perSecond: z.number().nonnegative(),
  remaining: z.number().nonnegative(), available: z.boolean(),
  modelId: text(100), voices: z.array(text(40)), languages: z.array(text(40)),
});
export const VoiceQuotes = z.array(VoiceQuote).max(2);
export const VoiceOutput = z.union([
  z.strictObject({ text: text(8000) }),
  z.strictObject({ wav: z.string().max(699052).regex(/^[A-Za-z0-9+/]+={0,2}$/) }),
]);
export const UpForkOps = [
  z.strictObject({ op: z.literal("upfork.voice.options") }),
  z.strictObject({ op: z.literal("upfork.voice"), quote: VoiceQuote,
    wav: z.string().max(699052).optional(), text: text(200).optional() }),
  z.strictObject({ op: z.literal("upfork.models"), refresh: z.boolean().optional() }),
  z.strictObject({ op: z.literal("upfork.account") }),
  /** Local profile for the sidebar, without refreshing knowledge or quotas. */
  z.strictObject({ op: z.literal("upfork.profile") }),
  z.strictObject({ op: z.literal("upfork.signin.start") }),
  z.strictObject({ op: z.literal("upfork.signin.poll"), flowId: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("upfork.signin.cancel"), flowId: z.string().min(1).max(64) }),
  /** The `cairn://auth/callback?…` link the operating system gave main (the fallback return of the sign-in). */
  z.strictObject({ op: z.literal("upfork.signin.callback"), url: z.string().min(1).max(4000) }),
  z.strictObject({ op: z.literal("upfork.signout") }),
  /** The master switch "UpFork knowledge" (on by default), or one project's own switch. */
  z.strictObject({ op: z.literal("knowledge.set"), enabled: z.boolean() }),
  z.strictObject({ op: z.literal("knowledge.project"), environmentId: z.string().min(1).max(64), enabled: z.boolean() }),
  /** A search the person makes by hand: works with the master switch off (it is their action). */
  z.strictObject({ op: z.literal("knowledge.search"), query: z.string().trim().min(2).max(2000) }),
  /** "Helped" / "Did not help": recorded here; sent to UpFork only when `send` is the person's choice. */
  z.strictObject({ op: z.literal("lesson.rate"), sessionId, lessonNumber: z.string().regex(/^[LT]-[A-Z0-9]{4}$/), helped: z.boolean(), send: z.boolean(), note: z.string().max(1000).optional() }),
  /**
   * The person's click in the draft dialog (Ramin's decision of 2026-11-14): "Send and publish" (`publish: true`) or
   * "Draft only" (`publish: false`). Only this op ever sends a lesson, and only the window's two buttons send it.
   * `freshKey`: after UpFork said the key was used for a different lesson (409), the person chose to send it as a new one.
   */
  z.strictObject({ op: z.literal("lesson.draft.send"), sessionId, draftId: z.string().min(1).max(64), fields: LessonDraftFields, publish: z.boolean(), freshKey: z.boolean().optional() }),
  /** The sent-lessons page (policy item 14): the list, and a drop / take-off the person confirmed. */
  z.strictObject({ op: z.literal("upfork.lessons") }),
  z.strictObject({ op: z.literal("upfork.lessons.remove"), id: z.string().min(1).max(64) }),
  /** ST1 (U1d): the author's own Publish of a lesson that waits as a draft; only on their click. */
  z.strictObject({ op: z.literal("upfork.lessons.publish"), id: z.string().min(1).max(64) }),
  /** The sharing deal, the person's choice (the first-sign-in question or the switch). */
  z.strictObject({ op: z.literal("upfork.sharing"), enabled: z.boolean() }),
  /** "No lessons from this project": it never drafts or sends one. */
  z.strictObject({ op: z.literal("knowledge.lessons.project"), environmentId: z.string().min(1).max(64), enabled: z.boolean() }),
  z.strictObject({ op: z.literal("knowledge.lessons.open"), path: z.string().min(1).max(32768), environmentId: z.string().min(1).max(64).optional(), enabled: z.boolean().optional() }),
  z.strictObject({ op: z.literal("lesson.draft.dismiss"), sessionId, draftId: z.string().min(1).max(64) }),
  z.strictObject({ op: z.literal("mcp.servers") }),
  z.strictObject({ op: z.literal("mcp.add"), name: z.string().trim().min(1).max(80), url: z.string().trim().min(8).max(2000) }),
  z.strictObject({ op: z.literal("mcp.remove"), serverId }),
  z.strictObject({ op: z.literal("mcp.refresh"), serverId }),
  /** One tool's level, or a whole group's (read-only / write). Refused in plain words where a lock forbids it. */
  z.strictObject({ op: z.literal("mcp.level"), serverId, tool: z.string().min(1).max(128).optional(), group: z.enum(["read", "write"]).optional(), level: McpLevel }),
] as const;

export const SignInStart = z.strictObject({ flowId: z.string().max(64), authorizeUrl: z.string().max(4000), redirect: z.enum(["loopback", "scheme"]) });
export const SignInPoll = z.strictObject({ state: z.enum(["waiting", "done", "failed", "cancelled"]), words: text(800).optional(), account: UpForkAccount.optional() });
export type SignInStart = z.infer<typeof SignInStart>;
export type SignInPoll = z.infer<typeof SignInPoll>;

export const UpForkOpResults = [
  z.strictObject({ op: z.literal("upfork.voice.options"), quotes: VoiceQuotes }),
  z.strictObject({ op: z.literal("upfork.voice"), output: VoiceOutput }),
  z.strictObject({ op: z.literal("upfork.models"), view: HostedCatalogView }),
  z.strictObject({ op: z.literal("upfork.account"), account: UpForkAccount, knowledge: KnowledgeView }),
  z.strictObject({ op: z.literal("upfork.profile"), account: UpForkAccount }),
  z.strictObject({ op: z.literal("upfork.signin.start"), start: SignInStart }),
  z.strictObject({ op: z.literal("upfork.signin.poll"), poll: SignInPoll }),
  z.strictObject({ op: z.literal("upfork.signin.cancel") }),
  z.strictObject({ op: z.literal("upfork.signin.callback"), handled: z.boolean() }),
  z.strictObject({ op: z.literal("upfork.signout"), account: UpForkAccount, words: text(800) }),
  z.strictObject({ op: z.literal("knowledge.set"), knowledge: KnowledgeView }),
  z.strictObject({ op: z.literal("knowledge.project"), environmentId: z.string().max(64), enabled: z.boolean() }),
  z.strictObject({ op: z.literal("knowledge.search"), total: z.number().int().nonnegative(), lessons: z.array(LessonHit).max(20), words: text(800) }),
  z.strictObject({ op: z.literal("lesson.rate"), events, words: text(800) }),
  z.strictObject({
    op: z.literal("lesson.draft.send"),
    events,
    words: text(800),
    /** sent: UpFork took it (state waiting or published); refused: it did not, and `reason` says what the window offers. */
    outcome: z.enum(["sent", "refused"]),
    reason: z.enum(["signed_out", "scope", "conflict", "daily_cap", "check", "scrubbed", "project_off", "unreachable", "other"]).optional(),
    state: text(40).optional(),
    number: z.string().max(16).optional(),
    notPublished: text(800).optional(),
    /** `scrubbed`: the person's edit added something the scrubber replaces; these are the fields it would send, to read again. */
    fields: LessonDraftFields.optional(),
    replaced: z.array(ScrubReplacement).max(50).optional(),
  }),
  z.strictObject({ op: z.literal("upfork.lessons"), lessons: z.array(SentLesson).max(200), words: text(800) }),
  z.strictObject({ op: z.literal("upfork.lessons.remove"), lessons: z.array(SentLesson).max(200), words: text(800) }),
  /** `refused`: UpFork's word when it did not publish (`publishing_off`, `conflict`, …); absent on success. */
  z.strictObject({ op: z.literal("upfork.lessons.publish"), lessons: z.array(SentLesson).max(200), words: text(800), refused: text(40).optional() }),
  z.strictObject({ op: z.literal("upfork.sharing"), knowledge: KnowledgeView, words: text(800) }),
  z.strictObject({ op: z.literal("knowledge.lessons.project"), environmentId: z.string().max(64), enabled: z.boolean() }),
  z.strictObject({ op: z.literal("knowledge.lessons.open"), decided: z.boolean(), parentInGit: z.boolean().optional() }),
  z.strictObject({ op: z.literal("lesson.draft.dismiss"), events }),
  z.strictObject({ op: z.literal("mcp.servers"), servers: z.array(McpServerView).max(100) }),
  z.strictObject({ op: z.literal("mcp.add"), server: McpServerView }),
  z.strictObject({ op: z.literal("mcp.remove") }),
  z.strictObject({ op: z.literal("mcp.refresh"), server: McpServerView }),
  z.strictObject({ op: z.literal("mcp.level"), server: McpServerView }),
] as const;
