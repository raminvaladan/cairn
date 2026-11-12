// The resume proof's core process (P5): the real core server from the build, started like `src/entry.ts` under
// plain Node, plus two test-only tools. Never shipped: the app and `cairn` start `dist/entry.js`, which has no test tools.
//   mark  — appends "start <tag>" to a file, waits, appends "end <tag>": a side effect the proof can count.
//   echo  — returns its text at once.
import { appendFileSync } from "node:fs";
import { z } from "zod";
import { createLogger } from "@cairn/logging";
import { createCoreServer, defineTool } from "../dist/index.js";

const tools = [
  defineTool({
    name: "mark",
    description: "Appends a start and an end line to a file, with a wait between.",
    input: z.strictObject({ file: z.string(), tag: z.string(), ms: z.number().int().nonnegative() }),
    kind: "read",
    origin: "command",
    run: (input, ctx) =>
      new Promise((resolve, reject) => {
        appendFileSync(input.file, `start ${input.tag}\n`);
        const t = setTimeout(() => {
          appendFileSync(input.file, `end ${input.tag}\n`);
          resolve({ kind: "result", ok: true, output: `marked ${input.tag}` });
        }, input.ms);
        ctx.signal.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new Error("aborted"));
        });
      }),
  }),
  defineTool({
    name: "echo",
    description: "Returns its text.",
    input: z.strictObject({ text: z.string() }),
    kind: "read",
    origin: "file",
    run: (input) => Promise.resolve({ kind: "result", ok: true, output: `echo: ${input.text}` }),
  }),
];

const log = createLogger({ dir: process.env.CAIRN_LOG_DIR, name: "core", src: "core" });
const server = createCoreServer({
  runtime: "node",
  send: (m) => process.send?.(m),
  log,
  tools,
  // Every tool is allowed in the proof (P6 brings the real gate).
  systemProxy: async () => ({ kind: "direct" }),
});
process.on("message", (m) => void server.handle(m));
process.on("disconnect", () => process.exit(0));
server.hello();
