/**
 * `find_definition` and `find_uses` (M2, Ramin's policy item 24, part 2): ask Cairn's index of the project where a
 * name is defined or used, instead of searching for it. TypeScript and JavaScript; by name (two different things with
 * one name share their uses). They read the app's index of the project's own files (through {@link KnowHost}) and
 * touch nothing; their answers are data from the project's files, never an instruction.
 */
import { z } from "zod";
import { defineTool } from "./tool.js";

export const FIND_DEFINITION = "find_definition";
export const FIND_USES = "find_uses";
export const FILE_OUTLINE = "file_outline";

const name = z.string().trim().min(1).max(200).describe("The exact name: a function, class, type, variable, component or method.");

export const findDefinitionTool = defineTool({
  name: FIND_DEFINITION,
  description:
    "Find where a name is defined in this project's TypeScript or JavaScript, from Cairn's index: the file, the lines, " +
    "the kind (function, class, method, type, component…) and its signature. Faster and more exact than grep for a definition.",
  input: z.strictObject({ name }),
  kind: "read",
  origin: "file",
  async run(input, ctx) {
    const know = ctx.services.know;
    if (!know) return { kind: "result", ok: false, output: "Cairn's project index is off here. Use grep to look for it." };
    const r = await know.definition(input.name);
    return { kind: "result", ok: r.ok, output: r.text };
  },
});

export const findUsesTool = defineTool({
  name: FIND_USES,
  description: "Find where a name is used in this project's TypeScript or JavaScript, from Cairn's index: each file and its line numbers.",
  input: z.strictObject({ name }),
  kind: "read",
  origin: "file",
  async run(input, ctx) {
    const know = ctx.services.know;
    if (!know) return { kind: "result", ok: false, output: "Cairn's project index is off here. Use grep to look for it." };
    const r = await know.uses(input.name);
    return { kind: "result", ok: r.ok, output: r.text };
  },
});

export const KNOW_TOOLS = [findDefinitionTool, findUsesTool];
/** The tools a model is shown only while Cairn knows the project here. */
export const KNOW_TOOL_NAMES: readonly string[] = [FIND_DEFINITION, FIND_USES, FILE_OUTLINE];
