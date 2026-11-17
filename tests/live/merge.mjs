// L1: the live table of record from several runs' results.json, their rows taken together (a model topped up in a second
// run on the same code, for one). `node tests/live/merge.mjs <out.md> <results.json>…`
import { readFileSync, writeFileSync } from "node:fs";

const [out, ...files] = process.argv.slice(2);
if (!out || files.length === 0) throw new Error("usage: node tests/live/merge.mjs <out.md> <results.json>…");
/** @typedef {{ stamp?: string; model: string; task: string; run: number; passed: boolean; why: string; status: string; reason: string; ms: number; steps: number; tokensIn: number; tokensOut: number; cost: number; waits: string[]; trace?: string }} Row */
/** @type {{ stamp: string; keyUsageBefore: number; keyUsageAfter: number; results: Row[] }[]} */
const runs = files.map((f) => JSON.parse(readFileSync(f, "utf8")));
/** @type {Row[]} */
const rows = runs.flatMap((r) => r.results.map((x) => ({ ...x, stamp: r.stamp })));
// A run the harness could not start (the key could not be added: the network) is "not run", not a model's failure.
const counted = rows.filter((r) => r.status !== "harness");
const notRun = rows.filter((r) => r.status === "harness");
const models = [...new Set(rows.map((r) => r.model))];
const tasks = [...new Set(rows.map((r) => r.task))].sort();
/** @returns {number} */
const med = (/** @type {number[]} */ xs) => (xs.length ? ([...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0) : 0);
/** @param {string} m @param {string} t */
const cell = (m, t) => {
  const rs = counted.filter((r) => r.model === m && r.task === t);
  const skipped = notRun.filter((r) => r.model === m && r.task === t).length;
  if (rs.length === 0) return skipped ? `not run ×${skipped}` : "–";
  return `${rs.filter((r) => r.passed).length}/${rs.length}${skipped ? ` (+${skipped} not run)` : ""} · ${Math.round(med(rs.map((r) => r.ms)) / 1000)} s · ${med(rs.map((r) => r.steps))} steps · ${Math.round(med(rs.map((r) => r.tokensIn + r.tokensOut)) / 1000)}k tok`;
};
const lines = [`| Task | ${models.join(" | ")} |`, `|---|${models.map(() => "---").join("|")}|`, ...tasks.map((t) => `| ${t} | ${models.map((m) => cell(m, t)).join(" | ")} |`)];
lines.push(`| **all** | ${models.map((m) => `${counted.filter((r) => r.model === m && r.passed).length}/${counted.filter((r) => r.model === m).length}`).join(" | ")} |`);
const waits = rows.flatMap((r) => r.waits.map((w) => `${r.model} · ${r.task} · ${r.stamp} run ${r.run}: ${w}`));
const fails = counted.filter((r) => !r.passed).map((r) => `- ${r.model} · ${r.task} · ${r.stamp} run ${r.run}: ${r.why} (${r.status}/${r.reason}). ${r.trace ?? ""}`);
const skippedLines = notRun.map((r) => `- ${r.model} · ${r.task} · ${r.stamp} run ${r.run}: ${r.why}`);
const spend = runs.map((r) => `${r.stamp}: key usage ${r.keyUsageBefore} → ${r.keyUsageAfter}`);
const md = `# L1 live table of record\n\nRuns: ${runs.map((r) => r.stamp).join(", ")}.\n\n${lines.join("\n")}\n\nCells: runs passed / runs, then medians of wall time, model steps (model calls) and tokens (in + out).\n\nSpend: ${spend.join("; ")}. Recorded cost of every request: ${rows.every((r) => r.cost === 0) ? "0" : "NOT 0"}.\n\nWaits for the provider or the connection: ${waits.length === 0 ? "none" : `\n\n${waits.map((w) => `- ${w}`).join("\n")}`}\n\nFailures, with the model's own trace:\n\n${fails.join("\n") || "- none"}\n\nNot run (the harness could not start the session):\n\n${skippedLines.join("\n") || "- none"}\n`;
writeFileSync(out, md);
process.stdout.write(md);
