// `node tests/e2e/idle-table.mjs <log>`: the idle budget's readings in a run log (its "[p7] <state>: {json}" lines) as
// one row per state per run: total, GPU process, everything else, the core, the window's state, the machine's CPU, and
// which limit each breaks (everything but the GPU process under 190 MiB, the total under 300). S1.
import { readFileSync } from "node:fs";

const text = readFileSync(process.argv[2], "utf8");
const rows = [];
for (const line of text.split(/\r?\n/)) {
  const m = /\[p7\] (no session|120 events|5,000 events): (\{.*\})\s*$/.exec(line);
  if (!m) continue;
  const r = JSON.parse(m[2]);
  const gpu = r.byRole?.["gpu-process"]?.privateMiB ?? 0;
  rows.push({ state: m[1], total: r.privateMiB, gpu, rest: Math.round((r.privateMiB - gpu) * 10) / 10, core: r.byRole?.["utility: core"]?.privateMiB ?? 0, window: r.window ? "on top" : "as the desktop had it", cpu: `${r.machine?.before?.cpuLoadPercent ?? "?"}–${r.machine?.after?.cpuLoadPercent ?? "?"} %`, idleCpu: r.idleCpuSecondsOver?.percentOfOneCore });
}
console.log("| Run | State | Total | GPU | Without GPU | Core | Window | Machine CPU | Idle CPU (one core) | Breaks |");
console.log("|---|---|---|---|---|---|---|---|---|---|");
rows.forEach((r, i) => {
  const breaks = [r.rest >= 190 ? "190" : "", r.total >= 300 ? "300" : ""].filter(Boolean).join(", ") || "—";
  console.log(`| ${Math.floor(i / 3) + 1} | ${r.state} | ${r.total} | ${r.gpu} | ${r.rest} | ${r.core} | ${r.window} | ${r.cpu} | ${r.idleCpu} % | ${breaks} |`);
});
for (const state of ["no session", "120 events", "5,000 events"]) {
  const s = rows.filter((r) => r.state === state);
  if (!s.length) continue;
  const range = (k) => `${Math.min(...s.map((r) => r[k]))}–${Math.max(...s.map((r) => r[k]))}`;
  console.log(`${state}: n=${s.length}, total ${range("total")}, GPU ${range("gpu")}, without GPU ${range("rest")}; over 300: ${s.filter((r) => r.total >= 300).length}, over 190 without GPU: ${s.filter((r) => r.rest >= 190).length}`);
}
