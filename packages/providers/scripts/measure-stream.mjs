// Measures first-token delay and the client's overhead per stream chunk, with the fake provider in ITS OWN PROCESS
// (in one process the server's write loop and the client share a thread, which inflates both numbers).
//
//   pnpm --filter @cairn/providers build && node packages/providers/scripts/measure-stream.mjs
//
// Port 7313 (the fake provider's, BUILD-RULES). Five runs per adapter; prints each run and the median.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const { adapterFor, runChat } = await import(new URL(`file:///${join(dist, "index.js").replaceAll("\\", "/")}`).href);
const { testPassport } = await import(new URL(`file:///${join(dist, "fake", "index.js").replaceAll("\\", "/")}`).href);

const EVENTS = 1_000;
const dir = mkdtempSync(join(tmpdir(), "cairn-measure-"));
const scriptPath = join(dir, "script.json");
writeFileSync(scriptPath, JSON.stringify({ turns: [{ reply: { kind: "text", text: "x".repeat(EVENTS * 4) }, chunkChars: 4 }] }));

const server = spawn(process.execPath, [join(dist, "fake", "cli.js"), "--script", scriptPath, "--port", "7313"], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("fake provider did not start in 10 s")), 10_000);
  server.stdout.on("data", (d) => {
    if (String(d).includes("listening")) {
      clearTimeout(timer);
      resolve();
    }
  });
});

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
try {
  for (const format of ["anthropic", "openai"]) {
    const firsts = [];
    const perChunk = [];
    for (let run = 0; run < 5; run++) {
      const started = performance.now();
      let first = 0;
      let n = 0;
      for await (const e of runChat({
        adapter: adapterFor(format),
        endpoint: { baseUrl: "http://127.0.0.1:7313/v1", apiKey: "PLACEHOLDER.measure.not.real" },
        passport: testPassport(format),
        request: { model: "fake-model", system: [], tools: [], messages: [{ role: "user", content: [{ type: "text", text: "go" }] }], maxOutputTokens: 64 },
        route: { kind: "direct" },
        timeouts: { connectMs: 2_000, firstByteMs: 5_000, idleMs: 3_000, totalMs: 30_000 },
      })) {
        if (e.type === "text") {
          if (!first) first = performance.now() - started;
          n++;
        }
      }
      if (n !== EVENTS) throw new Error(`expected ${EVENTS} text events, got ${n}`);
      firsts.push(first);
      perChunk.push(((performance.now() - started - first) / n) * 1000);
    }
    console.log(
      `${format}: first token ${firsts.map((x) => x.toFixed(1)).join(", ")} ms (median ${median(firsts).toFixed(1)}); ` +
        `per chunk ${perChunk.map((x) => x.toFixed(0)).join(", ")} µs (median ${median(perChunk).toFixed(0)})`,
    );
  }
} finally {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
}
