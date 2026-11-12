import { describe, expect, it } from "vitest";
import { z } from "zod";
import { LOOP_TOOLS, ToolRegistry, applyTaskList, defaultGate, defineTool, readOutputTool } from "./index.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

describe("the task list rule (brief §6.3), in code", () => {
  it("refuses two in progress, starts the first pending when none is, and accepts one", () => {
    expect(applyTaskList([{ text: "a", state: "in_progress" }, { text: "b", state: "in_progress" }])).toMatchObject({ ok: false });
    expect(applyTaskList([{ text: "a", state: "completed" }, { text: "b", state: "pending" }])).toMatchObject({ ok: true, items: [{ state: "completed" }, { id: "2", state: "in_progress" }] });
    expect(applyTaskList([{ text: "a", state: "completed" }])).toEqual({ ok: true, items: [{ id: "1", text: "a", state: "completed" }] });
    expect(applyTaskList([{ id: "x", text: "a", state: "pending" }, { id: "x", text: "b", state: "in_progress" }])).toMatchObject({ ok: true, items: [{ id: "x" }, { id: "x-2" }] });
  });
});

describe("the registry", () => {
  const registry = new ToolRegistry([
    ...LOOP_TOOLS,
    defineTool({ name: "t", description: "d", input: z.strictObject({ n: z.number() }), kind: "write", origin: "file", run: () => Promise.resolve({ kind: "result", ok: true, output: "" }) }),
  ]);

  it("gives JSON Schema definitions, sorted, without $schema", () => {
    const defs = registry.definitions();
    expect(defs.map((d) => d.name)).toEqual(["ask_user", "read_output", "t", "task_list"]);
    expect(defs.find((d) => d.name === "t")?.inputSchema).toEqual({ type: "object", properties: { n: { type: "number" } }, required: ["n"], additionalProperties: false });
  });

  it("refuses unknown tools, invalid JSON and schema mismatches with words the model can act on", () => {
    expect(registry.validate({ name: "nope", input: {} })).toMatchObject({ ok: false, code: "unknown_tool" });
    expect(registry.validate({ name: "t", input: {}, inputError: "Unexpected token" })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(registry.validate({ name: "t", input: { n: "1" } })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/^The arguments for t do not match its schema, so it was not run: n: /) });
    expect(registry.validate({ name: "t", input: { n: 1 } })).toMatchObject({ ok: true, input: { n: 1 } });
  });

  it("the default gate allows the loop's tools and asks about a write", async () => {
    const write = registry.get("t");
    const loop = registry.get("task_list");
    if (!write || !loop) throw new Error("missing tool");
    expect(await defaultGate.check({ callId: "c", tool: loop, input: {}, mode: "manual" })).toEqual({ decision: "allow", by: "mode" });
    expect(await defaultGate.check({ callId: "c", tool: write, input: { n: 1 }, mode: "manual" })).toMatchObject({ ask: { risk: "medium" } });
  });

  it("read_output pages through a stored output", async () => {
    const ctx = toolCtx(makeServices(["."]), { storedOutput: (id: string) => (id === "x" ? "0123456789" : undefined) });
    expect(await readOutputTool.run({ callId: "x", offset: 4, limit: 3 }, ctx)).toMatchObject({ ok: true, output: expect.stringContaining("456\n[3 more characters") });
    expect(await readOutputTool.run({ callId: "y" }, ctx)).toMatchObject({ ok: false });
  });
});
