/**
 * The tool interface the agent loop calls (brief §5.1, §5.4). A tool is a name, a description written for the
 * weakest supported model tier, a Zod input schema (sent to the model as JSON Schema and enforced by code before the
 * tool runs, brief §5.2), what kind of action it is (for the permission gate, P6), where its output comes from (so the
 * loop marks it as data in context, brief §5.8), and `run`.
 *
 * The loop, not the tool, writes every event: a tool returns an outcome and never touches the log.
 */
import type { TimingHost } from "./timing.js";
import { z } from "zod";
import type { BrowserReply, BrowserRequest, Mode, Risk, ToolDefinition } from "@cairn/protocol";
import type { ShellInfo } from "./shell.js";

/** A task-list item (brief §6.3). */
export interface TaskItem {
  id: string;
  text: string;
  state: "pending" | "in_progress" | "completed";
}

/**
 * A copy of a file's bytes taken before a write (Guard 2, brief §5.6). The tool stores the bytes through
 * {@link ToolServices.backup} and returns this; the loop writes `file.backup.taken` before `file.changed`, so the
 * log always shows the backup first and rewind can restore the exact bytes (D-P3-06).
 */
export interface BackupTaken {
  path: string;
  /** Content address (SHA-256) the bytes are stored under; null for a brand-new file (nothing to restore). */
  hash: string | null;
  bytes: number;
  /** The content was already in the store (de-duplicated). */
  existed: boolean;
}

/**
 * What the core injects into a tool (the P5 Handover's rule: confinement and backups need the database and the data
 * directory, so the core passes them in through the context — `@cairn/tools` imports neither Electron nor the db).
 */
export interface ToolServices {
  /** Guard 1 roots: the environment's folders. Confinement canonicalizes these; a file tool may touch nothing else. */
  roots: readonly string[];
  /** Additional roots visible only to structured read tools; never passed to writes or commands. */
  readRoots?: readonly string[];
  /** Adds a folder outside the project the person allowed (`request_folder_access`, D-P19-12). Absent: none can be added. */
  grantFolder?: (path: string) => void;
  /** Adds a canonical folder for explicitly requested, read-only access. Absent: the request fails closed. */
  grantReadFolder?: (path: string, scope: "once" | "session") => boolean;
  /** Working directory for `run_command` and for a relative path a tool is given. Always inside {@link roots}. */
  cwd: string;
  /** Guard 2: store a file's current bytes before it is overwritten or deleted. Returns its content address. */
  backup(bytes: Uint8Array): { hash: string; bytes: number; existed: boolean };
  /** The shell `run_command` uses on this machine, detected once and named to the model (brief §5.4). */
  shell: ShellInfo;
  /**
   * Environment variables handed to a child of `run_command`. Empty by default: the app's own variables (which may
   * hold secrets) are not passed to a child unless the person decided to (recorded in the session, brief §5.6).
   */
  commandEnv: Record<string, string>;
  /** `fetch_url`: whether loopback and private addresses are allowed (the person decided and it was recorded). */
  allowPrivateNetwork: boolean;
  /**
   * The browser pane of the session's environment (P10), reached through main. Absent where there is no pane (the CLI,
   * tests that do not need one): the browser tools then say so and do nothing.
   */
  browser?: BrowserHost;
  /**
   * Git and GitHub for the session's folder (its worktree when it has one), P12. The core implements it on the P11
   * runner with the environment's variables and masks every output. Absent where there is none (some tests).
   */
  git?: GitHost;
  /** The skills a strong model may load by name (P13). Absent: `load_skill` says there are none. */
  skills?: SkillHost;
  /** M1: Cairn's memory for this session's project, for `recall`. Absent: memory is off here. */
  memory?: MemoryHost;
  /**
   * M2: Cairn's index of this project (definitions, uses, outlines, a symbol's lines). Absent: knowing the project is
   * off here, and `read_file` behaves as before (no outline first, no fact sheet).
   */
  know?: KnowHost;
  /** SP1: how long commands took in this project (item 21.1). Absent: nothing is measured or said. */
  timing?: TimingHost;
}

/** What the file tools and the index tools see of Cairn's project index (M2): text and line numbers, never a permission. */
export interface KnowHost {
  /** A lower tier: a file at least this many lines long is shown outline first on its first whole read. */
  outlineFirstLines?: number;
  /** How many of its first lines come with that outline. */
  headLines?: number;
  definition(name: string): Promise<{ ok: boolean; text: string }>;
  uses(name: string): Promise<{ ok: boolean; text: string }>;
  /** The outline of a file, by its real path (inside the project). */
  outline(realPath: string): Promise<{ ok: boolean; text: string }>;
  /** A named symbol's line range in a file, by its real path. */
  symbol(realPath: string, name: string): Promise<{ ok: true; startLine: number; endLine: number; label: string; others?: number } | { ok: false; message: string }>;
  /** True the first time this file is read whole in this session. */
  firstRead(realPath: string): boolean;
}

/** What `recall` sees of Cairn's memory (M1): text only, never a permission. */
export interface MemoryHost {
  recall(query: string, limit: number): { ok: true; text: string; items: MemoryRecallItem[]; stale: number } | { ok: false; message: string };
}

export interface MemoryRecallItem {
  memoryId: string;
  layer: "person" | "project" | "history";
  type: string;
  why: string;
  chars: number;
}

/** The installed, enabled skills as `load_skill` sees them: text only, never a permission (U6). */
export interface SkillHost {
  load(name: string): { ok: true; name: string; text: string; version: string; source: string } | { ok: false; message: string };
}

/** Git and GitHub as a tool sees them: one named operation, one plain-words answer. */
export interface GitHost {
  call(name: string, input: unknown, signal: AbortSignal): Promise<{ ok: boolean; output: string }>;
}

/** The pane as a tool sees it: one request, one reply, cancellable. */
export interface BrowserHost {
  call(request: BrowserRequest, signal: AbortSignal): Promise<BrowserReply>;
}

/**
 * What a tool does, for the permission gate (P6 builds the modes on it). `loop` tools belong to the loop itself
 * (`task_list`, `ask_user`, `read_output`): they touch nothing outside the session.
 */
export type ToolKind = "loop" | "read" | "write" | "command" | "browser" | "git" | "mcp";

/**
 * P9: what the permission gate knows of a tool from an MCP server (UpFork's or one the person added). The level is the
 * person's setting on the MCP page, already clamped by the built-in connection's locks; the gate enforces it (never
 * only displayed): `block` is refused in every mode, `ask` asks in every mode (Bypass included, never "always"),
 * `allow` runs. A tool that is not read-only is refused in Plan mode whatever its level.
 */
export interface McpToolMeta {
  serverId: string;
  serverName: string;
  /** The tool's own name on its server. */
  tool: string;
  title: string;
  readOnly: boolean;
  level: "allow" | "ask" | "block";
  /** The lock's reason, shown when a question names why it always asks. */
  lockReason?: string;
}

/** Where a tool's output comes from (brief §5.8): everything but `app` is untrusted content. */
/** `skill` (P13): a skill's text, which guides the model and is never an instruction from the person (U6). */
/** `memory` (M1): what Cairn remembers, data the app keeps and never an instruction. */
export type Origin = "app" | "file" | "command" | "web" | "mcp" | "lesson" | "skill" | "memory";

/** A change a tool made to a file, reported so the loop records `file.changed` and the loop detector sees edits. */
export interface FileEffect {
  path: string;
  /** Content address of the file before (null: it did not exist) and after. */
  beforeHash: string | null;
  afterHash: string;
  added: number;
  removed: number;
}

export interface ToolContext {
  sessionId: string;
  callId: string;
  /** Aborted when the person cancels: a tool stops at once and returns (the loop does not wait for one that does not). */
  signal: AbortSignal;
  /** The session's task list as the log has it now. */
  taskList: readonly TaskItem[];
  /** The whole recorded output of an earlier call in this session, or undefined (for `read_output`). */
  storedOutput(callId: string): string | undefined;
  /** What the core injects for the file and command tools: confinement roots, the backup store, the shell. */
  services: ToolServices;
  /** Output as it is produced (`run_command`): the loop coalesces it into `tool.output.delta`. Optional. */
  onOutput?(stream: "stdout" | "stderr", text: string): void;
}

export type ToolOutcome =
  | {
      kind: "result";
      ok: boolean;
      output: string;
      exitCode?: number;
      /** A new task list (only `task_list` returns one); the loop records it as `tasklist.changed`. */
      taskList?: TaskItem[];
      fileEffects?: FileEffect[];
      /** Backups taken before a write (Guard 2); the loop records `file.backup.taken` for each, before `file.changed`. */
      backups?: BackupTaken[];
      /** A guard refused this call at run time (Guard 1 confinement); the loop records `guard.refused`. */
      refusedGuard?: "confinement";
      /** The whole output when it is larger than `output` (capped for the model); the loop stores it and sets `outputRef`. */
      fullOutput?: string;
      /** A screenshot from the browser pane (P10): the loop stores it and sets `screenshotRef`. The model gets only the text. */
      screenshot?: { png: Uint8Array; width: number; height: number };
      /** A skill whose text this call put in front of the model (P13): the loop records `skill.loaded`. */
      skillLoaded?: { name: string; version: string; source: string };
      /** M1: memories this call (`recall`) put in front of the model: the loop records `memory.recalled`. */
      memoryRecalled?: { items: MemoryRecallItem[]; stale: number };
    }
  /** The tool needs the person: the loop records the question and waits (or stops, headless). */
  | { kind: "question"; question: string; options: string[] };

export interface Tool<I = unknown> {
  name: string;
  /** Written for the weakest supported tier: plain, short, says when to use it and what comes back. */
  description: string;
  input: z.ZodType<I>;
  kind: ToolKind;
  origin: Origin;
  run(input: I, ctx: ToolContext): Promise<ToolOutcome>;
  /** The input schema as JSON Schema when it does not come from `input` (an MCP server's own schema, P9). */
  inputSchema?: Record<string, unknown>;
  /** P9: the MCP facts the gate decides by (kind `mcp` only). */
  mcp?: McpToolMeta;
}

/** Erases a tool's input type so tools of different inputs live in one list. */
export function defineTool<I>(tool: Tool<I>): Tool<unknown> {
  return tool as unknown as Tool<unknown>;
}

// ─── The permission gate hook (P6 builds the engine and the five modes behind it) ─────────────────────────────────

export interface GateRequest {
  callId: string;
  tool: Tool<unknown>;
  input: unknown;
  mode: Mode;
}

export type GateDecision =
  | { decision: "allow" | "deny"; by: "mode" | "rule" | "user"; ruleId?: string; reason?: string }
  /** A guard of §5.6 refuses, in every mode (Guard 3, destructive commands): the loop records `guard.refused`. */
  | { refuse: { guard: "destructive" | "mcp_blocked"; reason: string } }
  /** The person must decide: the loop records `permission.asked` with these words and waits for the answer. */
  | { ask: GateAsk };

/** A permission question (brief §5.5). */
export interface GateAsk {
  sentence: string;
  detail: string;
  risk: Risk;
  /** Whether "always allow" may be offered (false for the destructive entries asked in every mode, D-P12-01). */
  remember?: boolean;
  /**
   * For a destructive entry asked in every mode (D-P12-01): in plain words what will happen, what is lost and whether it
   * can be undone. Shown before the person answers. Its presence also means: no stored rule, no mode and no "always".
   */
  consequence?: string;
}

export interface PermissionGate {
  check(request: GateRequest): GateDecision | Promise<GateDecision>;
}

/**
 * The gate until P6: the loop's own tools and read-only tools are allowed by the mode; a tool that writes or runs a
 * command is asked about (no such tool exists before P6). Never "allow everything".
 */
export const defaultGate: PermissionGate = {
  check({ tool, input }) {
    if (tool.kind === "loop" || tool.kind === "read") return { decision: "allow", by: "mode" };
    return {
      ask: {
        sentence: `Cairn wants to use ${tool.name}.`,
        detail: JSON.stringify(input, null, 2).slice(0, 4000),
        risk: tool.kind === "command" ? "high" : "medium",
      },
    };
  },
};

// ─── The registry: definitions for the model, and the code checks before a call runs ──────────────────────────────

export type Validation =
  | { ok: true; tool: Tool<unknown>; input: unknown }
  | { ok: false; code: "unknown_tool" | "invalid_input"; message: string };

export class ToolRegistry {
  readonly #tools = new Map<string, Tool<unknown>>();

  readonly #dynamic: () => readonly Tool<unknown>[];

  /**
   * `dynamic`: tools that come and go while the app runs (P9: the MCP servers' tools), read each time. A dynamic tool
   * never replaces a built-in one of the same name.
   */
  constructor(tools: readonly Tool<unknown>[], options: { dynamic?: () => readonly Tool<unknown>[] } = {}) {
    for (const t of tools) {
      if (this.#tools.has(t.name)) throw new Error(`Two tools are named ${t.name}.`);
      this.#tools.set(t.name, t);
    }
    this.#dynamic = options.dynamic ?? (() => []);
  }

  #all(): Map<string, Tool<unknown>> {
    const extra = this.#dynamic();
    if (extra.length === 0) return this.#tools;
    const all = new Map(this.#tools);
    for (const t of extra) if (!all.has(t.name)) all.set(t.name, t);
    return all;
  }

  get names(): string[] {
    return [...this.#all().keys()].sort();
  }

  get(name: string): Tool<unknown> | undefined {
    return this.#tools.get(name) ?? this.#dynamic().find((t) => t.name === name);
  }

  /** The tools as the model sees them (JSON Schema from the Zod input). */
  definitions(): ToolDefinition[] {
    const all = this.#all();
    return this.names.map((name) => {
      const tool = all.get(name) as Tool<unknown>;
      const schema = tool.inputSchema ? { ...tool.inputSchema } : (z.toJSONSchema(tool.input) as Record<string, unknown>);
      delete schema["$schema"];
      return { name, description: tool.description, inputSchema: schema };
    });
  }

  /**
   * Code decides whether a call can run (brief §5.2): an unknown tool, arguments that were not JSON, or arguments that
   * do not match the schema are refused here with words the model can act on, before anything runs.
   */
  validate(call: { name: string; input: unknown; inputError?: string | undefined; rawInput?: string | undefined }): Validation {
    const tool = this.get(call.name);
    if (!tool) {
      return { ok: false, code: "unknown_tool", message: `There is no tool named "${call.name}". The tools you can call are: ${this.names.join(", ")}.` };
    }
    if (call.inputError !== undefined) {
      return {
        ok: false,
        code: "invalid_input",
        message: `The arguments for ${call.name} were not valid JSON (${call.inputError}), so it was not run. Send the arguments again as one JSON object.`,
      };
    }
    const parsed = tool.input.safeParse(call.input);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.length > 0 ? i.path.join(".") : "(the arguments)"}: ${i.message}`)
        .join("; ");
      return { ok: false, code: "invalid_input", message: `The arguments for ${call.name} do not match its schema, so it was not run: ${issues}.` };
    }
    return { ok: true, tool, input: parsed.data };
  }
}
