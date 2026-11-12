/**
 * The tool interface the agent loop calls (brief §5.1, §5.4). A tool is a name, a description written for the
 * weakest supported model tier, a Zod input schema (sent to the model as JSON Schema and enforced by code before the
 * tool runs, brief §5.2), what kind of action it is (for the permission gate, P6), where its output comes from (so the
 * loop marks it as data in context, brief §5.8), and `run`.
 *
 * The loop, not the tool, writes every event: a tool returns an outcome and never touches the log.
 */
import { z } from "zod";
import type { Mode, Risk, ToolDefinition } from "@cairn/protocol";

/** A task-list item (brief §6.3). */
export interface TaskItem {
  id: string;
  text: string;
  state: "pending" | "in_progress" | "completed";
}

/**
 * What a tool does, for the permission gate (P6 builds the modes on it). `loop` tools belong to the loop itself
 * (`task_list`, `ask_user`, `read_output`): they touch nothing outside the session.
 */
export type ToolKind = "loop" | "read" | "write" | "command";

/** Where a tool's output comes from (brief §5.8): everything but `app` is untrusted content. */
export type Origin = "app" | "file" | "command" | "web" | "mcp" | "lesson";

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
  /** The person must decide: the loop records `permission.asked` with these words and waits for the answer. */
  | { ask: { sentence: string; detail: string; risk: Risk } };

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

  constructor(tools: readonly Tool<unknown>[]) {
    for (const t of tools) {
      if (this.#tools.has(t.name)) throw new Error(`Two tools are named ${t.name}.`);
      this.#tools.set(t.name, t);
    }
  }

  get names(): string[] {
    return [...this.#tools.keys()].sort();
  }

  get(name: string): Tool<unknown> | undefined {
    return this.#tools.get(name);
  }

  /** The tools as the model sees them (JSON Schema from the Zod input). */
  definitions(): ToolDefinition[] {
    return this.names.map((name) => {
      const tool = this.#tools.get(name) as Tool<unknown>;
      const schema = z.toJSONSchema(tool.input) as Record<string, unknown>;
      delete schema["$schema"];
      return { name, description: tool.description, inputSchema: schema };
    });
  }

  /**
   * Code decides whether a call can run (brief §5.2): an unknown tool, arguments that were not JSON, or arguments that
   * do not match the schema are refused here with words the model can act on, before anything runs.
   */
  validate(call: { name: string; input: unknown; inputError?: string | undefined; rawInput?: string | undefined }): Validation {
    const tool = this.#tools.get(call.name);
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
