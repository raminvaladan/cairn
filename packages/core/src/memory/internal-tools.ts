import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, type Tool } from "@cairn/tools";
import type { MemoryService } from "./service.js";

const searchInput = z.strictObject({ query: z.string().trim().min(1).max(1000) });
const mcpSearchInput = searchInput.extend({ limit: z.number().int().min(1).max(10).optional(), asOf: z.iso.datetime({ offset: true }).optional(), history: z.boolean().optional() });
const openInput = z.strictObject({ entityId: z.string().min(26).max(26), revision: z.number().int().positive().optional(), start: z.number().int().nonnegative().optional() });
const mcpOpenInput = openInput.extend({ maxChars: z.number().int().min(1).max(6000).optional(), asOf: z.iso.datetime({ offset: true }).optional(), history: z.boolean().optional() });
const workInput = z.strictObject({ workId: z.string().min(26).max(26) });
const searchWireSchema = { type: "object", properties: { query: { type: "string" } }, required: ["query"] };
const openWireSchema = { type: "object", properties: { entityId: { type: "string" }, revision: { type: "integer" }, start: { type: "integer" } }, required: ["entityId"] };
const workWireSchema = { type: "object", properties: { workId: { type: "string" } }, required: ["workId"] };

/** Shared operation implementation for MCP and the provider's transport-safe native tool bridge. */
function runScoped(memory: MemoryService, sessionId: string, logicalName: string, args: unknown): unknown {
  if (logicalName === "memory.search") {
    const input = mcpSearchInput.parse(args);
    return memory.searchForSession(sessionId, input.query, input.limit, input.asOf, input.history);
  }
  if (logicalName === "memory.open") {
    const input = mcpOpenInput.parse(args);
    return memory.openForSession(sessionId, input.entityId, input.revision, input.start, input.maxChars, input.asOf, input.history);
  }
  if (logicalName === "work.get_state") return memory.workForSession(sessionId, workInput.parse(args).workId);
  throw new Error("Unknown internal memory tool");
}

/** The model provider accepts only the transport-safe names; these are bridged to the logical MCP tool names. */
export function internalMemoryTools(memory: MemoryService): Tool<unknown>[] {
  return [
    defineTool({ name: "memory_search", description: "Search memory.", input: searchInput, inputSchema: searchWireSchema, kind: "read", origin: "memory", async run(input, ctx) { return { kind: "result", ok: true, output: JSON.stringify(runScoped(memory, ctx.sessionId, "memory.search", input)) }; } }),
    defineTool({ name: "memory_open", description: "Open a bounded memory range.", input: openInput, inputSchema: openWireSchema, kind: "read", origin: "memory", async run(input, ctx) { return { kind: "result", ok: true, output: JSON.stringify(runScoped(memory, ctx.sessionId, "memory.open", input)) }; } }),
    defineTool({ name: "work_get_state", description: "Read work state.", input: workInput, inputSchema: workWireSchema, kind: "read", origin: "memory", async run(input, ctx) { return { kind: "result", ok: true, output: JSON.stringify(runScoped(memory, ctx.sessionId, "work.get_state", input)) }; } }),
  ];
}

/** Real MCP server instance, bound to one trusted Cairn session and usable over InMemoryTransport. */
export class InternalMemoryMcpAdapter {
  readonly server: McpServer;
  constructor(memory: MemoryService, sessionId: string) {
    this.server = new McpServer({ name: "cairn-memory", version: "1.0.0" });
    this.server.registerTool("memory.search", { title: "Search Cairn memory", description: "Search permitted current project memory and source passages. Optional as-of history.", inputSchema: mcpSearchInput, annotations: { readOnlyHint: true } }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(runScoped(memory, sessionId, "memory.search", args)) }] }));
    this.server.registerTool("memory.open", { title: "Open Cairn memory", description: "Open a bounded source range by stable memory ID with an access recheck.", inputSchema: mcpOpenInput, annotations: { readOnlyHint: true } }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(runScoped(memory, sessionId, "memory.open", args)) }] }));
    this.server.registerTool("work.get_state", { title: "Read Cairn work state", description: "Read this project's structured work state and next eligible step.", inputSchema: workInput, annotations: { readOnlyHint: true } }, async (args) => ({ content: [{ type: "text", text: JSON.stringify(runScoped(memory, sessionId, "work.get_state", args)) }] }));
  }
}
