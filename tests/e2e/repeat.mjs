// `pnpm test:e2e:repeat [N] [-- playwright args]`: runs the whole e2e suite N times (default 3) and prints which spec
// failed in which run (S1). BUILD-RULES: a phase's whole run that fails is repeated with this and reported with its
// table, never waved through as "it passed alone".
//
// Before each run it waits for mains power (Win32_Battery.BatteryStatus 2) and records the CPU load; during each run
// it samples this machine's CPU every 5 s (os.cpus(), no extra process), so a failure can be read against the load
// at the minute it happened. Everything lands in artifacts/s1/repeat/<stamp>/: run-<i>.json (Playwright's JSON
// report), run-<i>.log (its list output), run-<i>.cpu.tsv, and table.md.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const argv = process.argv.slice(2);
const dash = argv.indexOf("--");
const own = dash === -1 ? argv : argv.slice(0, dash);
const pwArgs = dash === -1 ? [] : argv.slice(dash + 1);
const runs = Number(own[0] ?? process.env["CAIRN_E2E_REPEAT"] ?? 3);
if (!Number.isInteger(runs) || runs < 1) throw new Error(`usage: pnpm test:e2e:repeat [N] [-- playwright args]; got ${own[0]}`);

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
// B1: the NARSIS runner names the folder, so it can bring exactly this run's results back.
const outDir = process.env["CAIRN_REPEAT_DIR"] ? join(ROOT, process.env["CAIRN_REPEAT_DIR"]) : join(ROOT, "artifacts", "s1", "repeat", stamp);
mkdirSync(outDir, { recursive: true });

const PS = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
function ps(command) {
  try {
    return execFileSync(PS, ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}
const batteryStatus = () => ps("(Get-CimInstance Win32_Battery).BatteryStatus");
const cpuLoad = () => ps("(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average");

async function waitForMains() {
  for (;;) {
    const status = batteryStatus();
    // No battery at all (a desktop) prints nothing: that is mains too.
    if (status === "" || status === "2") return status || "none";
    console.log(`[repeat] ${new Date().toISOString()} battery status ${status}, not on mains: waiting 60 s`);
    await new Promise((r) => setTimeout(r, 60_000));
  }
}

/** Samples the whole machine's CPU use every 5 s until stopped; returns the stop function. */
function sampleCpu(file) {
  const out = createWriteStream(file);
  out.write("time\tcpu_percent\n");
  let last = cpus().map((c) => c.times);
  const timer = setInterval(() => {
    const now = cpus().map((c) => c.times);
    let busy = 0;
    let total = 0;
    now.forEach((t, i) => {
      const p = last[i];
      const all = t.user + t.nice + t.sys + t.idle + t.irq - (p.user + p.nice + p.sys + p.idle + p.irq);
      total += all;
      busy += all - (t.idle - p.idle);
    });
    last = now;
    out.write(`${new Date().toISOString()}\t${total ? ((100 * busy) / total).toFixed(1) : "0"}\n`);
  }, 5000);
  return () => {
    clearInterval(timer);
    out.end();
  };
}

/** Colour codes in Playwright's error messages (built from a string: lint forbids a control character in a literal). */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** Every test in a Playwright JSON report: `file:line title` -> { status, ms, error }. */
function results(report) {
  const map = new Map();
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const last = t.results?.[t.results.length - 1];
        // With --repeat-each the same test comes back once per repeat: number them, so none hides another.
        let key = `${spec.file}:${spec.line} ${spec.title}`;
        if (map.has(key)) key = `${key} #${[...map.keys()].filter((k) => k.startsWith(key)).length + 1}`;
        const error = last?.error?.message ?? last?.errors?.[0]?.message ?? "";
        map.set(key, { status: last?.status ?? "notrun", ms: last?.duration ?? 0, error: error.replace(ANSI, "").split("\n")[0].slice(0, 160) });
      }
    }
    for (const s of suite.suites ?? []) walk(s);
  };
  for (const s of report.suites ?? []) walk(s);
  return map;
}

function runOnce(i) {
  return new Promise((resolve) => {
    const json = join(outDir, `run-${i}.json`);
    const log = createWriteStream(join(outDir, `run-${i}.log`));
    const stop = sampleCpu(join(outDir, `run-${i}.cpu.tsv`));
    const child = spawn(process.execPath, [join(ROOT, "node_modules/@playwright/test/cli.js"), "test", "--reporter=list,json,./tests/e2e/isolation-reporter.ts", ...pwArgs], {
      cwd: ROOT,
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: json, FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk) => {
        process.stdout.write(chunk);
        log.write(chunk);
      });
    }
    child.on("exit", (code) => {
      stop();
      const iso = join(ROOT, "test-results", "isolation.json");
      if (existsSync(iso)) copyFileSync(iso, join(outDir, `run-${i}.isolation.json`));
      log.end();
      resolve({ code, json });
    });
  });
}

const summary = [];
for (let i = 1; i <= runs; i++) {
  const battery = await waitForMains();
  const load = cpuLoad();
  const started = new Date();
  console.log(`[repeat] run ${i}/${runs} starts ${started.toISOString()} (battery status ${battery}, CPU ${load} %)`);
  const { code, json } = await runOnce(i);
  const ended = new Date();
  const map = existsSync(json) ? results(JSON.parse(readFileSync(json, "utf8"))) : new Map();
  summary.push({ i, started, ended, load, battery, code, map });
  const failed = [...map.values()].filter((r) => r.status !== "passed" && r.status !== "skipped").length;
  console.log(`[repeat] run ${i} ended ${ended.toISOString()}: exit ${code}, ${map.size - failed} / ${map.size} passed`);
}

// The table: one row per test that did not pass in at least one run, one column per run.
const keys = new Set();
for (const s of summary) for (const k of s.map.keys()) keys.add(k);
const bad = [...keys].filter((k) => summary.some((s) => (s.map.get(k)?.status ?? "notrun") !== "passed"));
const fmt = (d) => d.toISOString().slice(11, 16);
const lines = [];
lines.push(`| Run | Started (UTC) | Minutes | CPU before | Passed | Failed |`);
lines.push(`|---|---|---|---|---|---|`);
for (const s of summary) {
  const vals = [...s.map.values()];
  const passed = vals.filter((r) => r.status === "passed").length;
  lines.push(`| ${s.i} | ${s.started.toISOString().slice(0, 10)} ${fmt(s.started)} | ${((s.ended - s.started) / 60000).toFixed(1)} | ${s.load} % | ${passed} / ${vals.length} | ${vals.length - passed}${s.map.size === 0 ? " (no report)" : ""} |`);
}
lines.push("");
if (bad.length === 0) {
  lines.push(`Every test passed in every run (${keys.size} tests × ${summary.length} runs).`);
} else {
  lines.push(`| Test | ${summary.map((s) => `Run ${s.i}`).join(" | ")} |`);
  lines.push(`|---|${summary.map(() => "---").join("|")}|`);
  for (const k of bad) {
    lines.push(`| \`${k}\` | ${summary.map((s) => {
      const r = s.map.get(k);
      if (!r) return "not run";
      return r.status === "passed" ? "pass" : `**${r.status}**: ${r.error.replace(/\|/g, "\\|")}`;
    }).join(" | ")} |`);
  }
}
const table = lines.join("\n");
writeFileSync(join(outDir, "table.md"), `${table}\n`);
console.log(`\n${table}\n\n[repeat] written to ${relative(ROOT, outDir)}`);
process.exit(summary.every((s) => s.code === 0) ? 0 : 1);
