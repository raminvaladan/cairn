// `pnpm test:e2e:narsis [N]` (B1): the WHOLE e2e suite N times (default 2) on NARSIS, Ramin's second laptop, started
// from this one: ships the current commit, installs, packages, runs `tests/e2e/repeat.mjs N` there inside marzb's
// logged-in desktop session, brings the logs and the repeat table back to artifacts/b1/narsis/<stamp>/, prints the
// timing specs' numbers, and exits non-zero when a run failed. `pnpm test:narsis` is its twin for `pnpm test`.
//
// How it reaches the desktop (BUILD-RULES "Whole runs on NARSIS"): sshd runs as a service, so a command started over
// SSH has no desktop and cannot show or capture a window. The run is a scheduled task with an Interactive principal
// (it runs in the session of the logged-on user, needs no stored password, and exists only while the run lasts),
// started from SSH; it writes its log and exit code to files this script reads back. What must stay as it is there:
// marzb logged in, the screen unlocked, plugged in, lid open, on the same Wi-Fi.
//
// Rules it keeps (CLAUDE.md, BUILD-RULES): only the `laptop2` alias, BatchMode so nothing can prompt; the remote shell
// is cmd.exe, so every PowerShell step travels as a file; Node 22 first for our commands only (no `nvm use`);
// npmjs.org passed explicitly (his ~/.npmrc stays); TEMP, TMP and every cache (pnpm's store, Electron's,
// electron-builder's) point inside C:\Ramin\Cairn. The suite itself installs Cairn per-user into that TEMP and
// uninstalls it at its end (its shortcuts and uninstall entry go with it); this script checks afterwards that they are
// gone. No key or token is copied: the repository travels as a git bundle.
//
// Usage: node tests/e2e/narsis.mjs [N] [--unit] [--skip-install] [--skip-package] [-- playwright args]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const argv = process.argv.slice(2);
const dash = argv.indexOf("--");
const own = dash === -1 ? argv : argv.slice(0, dash);
const pwArgs = dash === -1 ? [] : argv.slice(dash + 1);
const flags = new Set(own.filter((a) => a.startsWith("--")));
const runs = Number(own.find((a) => !a.startsWith("--")) ?? 2);
const unit = flags.has("--unit");
if (!Number.isInteger(runs) || runs < 1) throw new Error("usage: node tests/e2e/narsis.mjs [N] [--unit] [--skip-install] [--skip-package] [-- playwright args]");

const HOST = "laptop2";
const BS = "\\";
const BASE = ["C:", "Ramin", "Cairn"].join(BS);
const REPO = [BASE, "Cairn"].join(BS);
const B1 = [BASE, "b1"].join(BS);
const win = (...parts) => parts.join(BS);
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const local = join(ROOT, "artifacts", "b1", "narsis", `${stamp}${unit ? "-unit" : ""}`);
mkdirSync(local, { recursive: true });
const SSH = ["-o", "BatchMode=yes", "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=30"];
const NL = "\r\n";

const say = (line) => console.log(`[narsis] ${new Date().toISOString().slice(11, 19)} ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A command in NARSIS's cmd.exe. Throws on a non-zero exit unless `ok` allows it. */
function ssh(command, o = {}) {
  let r;
  // The name is found by local-network lookup (no DNS entry), which misses now and then (1 in 8 short tries on
  // 2026-11-18): up to 20 tries, 6 s apart, before it is called unreachable.
  for (let n = 1; ; n++) {
    r = spawnSync("ssh", [...SSH, HOST, command], { encoding: "utf8", stdio: o.stream ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"], timeout: o.timeoutMs ?? 120_000 });
    // A call that hung (seen once: the Wi-Fi held the connection open with nothing coming) is tried again too.
    const hung = r.error !== undefined && /ETIMEDOUT/.test(String(r.error)) && n < 3;
    if (!hung && (!(r.status === 255 && /Could not resolve hostname/i.test(r.stderr ?? "")) || n >= 20)) break;
    spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 6000)"]);
  }
  if (r.error && /ETIMEDOUT/.test(String(r.error))) throw new Error("NARSIS did not answer in time: it is asleep, off or off the Wi-Fi.");
  if (r.status === 255) throw new Error(`NARSIS cannot be reached (ssh exit 255${r.stderr ? `: ${r.stderr.trim().split("\n")[0]}` : ""}): it is asleep, off or off the Wi-Fi.`);
  if (r.status !== 0 && !o.ok) throw new Error(`on NARSIS, exit ${r.status}: ${command}\n${(r.stdout ?? "").slice(-2000)}${(r.stderr ?? "").slice(-2000)}`);
  return { code: r.status, out: (r.stdout ?? "").trim() };
}
const remote = (winPath) => `${HOST}:${winPath.split(BS).join("/")}`;
function scp(from, to, recursive = false) {
  // The name lookup misses and the Wi-Fi drops a connection now and then ("scp: Connection closed"): up to 20 tries.
  for (let n = 1; ; n++) {
    const r = spawnSync("scp", [...SSH, "-q", ...(recursive ? ["-r"] : []), from, to], { encoding: "utf8", timeout: 900_000 });
    if (r.status === 0) return;
    if (n >= 20) throw new Error(`scp ${from} -> ${to} failed (${r.status}): ${r.stderr}`);
    spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 6000)"]);
  }
}
/** Writes a file here and copies it to C:\Ramin\Cairn\b1\<name> there. */
function put(name, body) {
  writeFileSync(join(local, name), body);
  scp(join(local, name), remote(win(B1, name)));
}
/** A PowerShell script run there from a file. */
function ps(name, lines, o = {}) {
  put(`${name}.ps1`, lines.join(NL));
  return ssh(`powershell -NoProfile -ExecutionPolicy Bypass -File ${win(B1, `${name}.ps1`)}`, o);
}

// Every command of ours there starts from this: Node 22 first, TEMP and every cache inside C:\Ramin\Cairn.
const ENV = [
  "@echo off",
  `set "PATH=%APPDATA%${BS}nvm${BS}v22.23.1;%PATH%"`,
  `set "TEMP=${win(BASE, "tmp")}"`,
  `set "TMP=${win(BASE, "tmp")}"`,
  `set "ELECTRON_CACHE=${win(BASE, "cache", "electron")}"`,
  `set "electron_config_cache=${win(BASE, "cache", "electron")}"`,
  `set "ELECTRON_BUILDER_CACHE=${win(BASE, "cache", "electron-builder")}"`,
  `set "npm_config_registry=https://registry.npmjs.org/"`,
  `set "npm_config_store_dir=${win(BASE, "cache", "pnpm-store")}"`,
  `set "npm_config_cache_dir=${win(BASE, "cache", "pnpm-cache")}"`,
  `set "npm_config_state_dir=${win(BASE, "cache", "pnpm-state")}"`,
  `set "npm_config_cache=${win(BASE, "cache", "npm")}"`,
  `set "npm_config_update_notifier=false"`,
  `set "FORCE_COLOR=0"`,
  // NARSIS has only Windows PowerShell 5.1, with no execution policy set (Restricted), so `npm` (npm.ps1) cannot run
  // in the commands and checks the suites start. Our processes only get the build laptop's policy, RemoteSigned
  // (process scope through this variable); no Windows setting changes (D-B1-05).
  `set "PSExecutionPolicyPreference=RemoteSigned"`,
  `set "pnpm_config_registry=https://registry.npmjs.org/"`,
  `set "pnpm_config_store_dir=${win(BASE, "cache", "pnpm-store")}"`,
  `set "pnpm_config_cache_dir=${win(BASE, "cache", "pnpm-cache")}"`,
  `set "pnpm_config_state_dir=${win(BASE, "cache", "pnpm-state")}"`,
  `set "PNPM_HOME=${win(BASE, "cache", "pnpm-home")}"`,
  `cd /d ${REPO}`,
].join(NL);

function preflight() {
  const head = execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["-C", ROOT, "status", "--porcelain"], { encoding: "utf8" }).trim();
  if (dirty) say(`note: this checkout has uncommitted changes; NARSIS gets the commit ${head.slice(0, 7)} only, not them`);
  // One mkdir per folder: in cmd.exe "if not exist A mkdir A& if …" makes the rest part of the first if (B1 found that the hard way).
  for (const dir of [B1, win(BASE, "tmp"), win(BASE, "cache")]) ssh(`if not exist ${dir} mkdir ${dir}`);
  const info = ps("preflight", [
    "$env:COMPUTERNAME",
    "$b = (Get-CimInstance Win32_Battery).BatteryStatus; if ($null -eq $b) { 'none' } else { $b }",
    "(Get-Process LogonUI -ErrorAction SilentlyContinue | Measure-Object).Count",
    "((query user 2>$null) | Select-String -SimpleMatch ' Active ' | Measure-Object).Count",
  ]).out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const [host, battery, locked, active] = info;
  if (!/narsis/i.test(host ?? "")) throw new Error(`laptop2 answered as ${host}, not NARSIS`);
  if (active === "0") throw new Error("Nobody is logged in on NARSIS's screen: marzb must stay logged in (the run needs his desktop).");
  if (locked !== "0") throw new Error("NARSIS's screen is locked: it must be unlocked for a run (windows are drawn and captured). Nothing was changed in Windows to get around it.");
  say(`NARSIS answers; battery status ${battery} (2 = mains; the repeat waits for mains before each run)`);
  return head;
}

function ship(head) {
  const bundle = join(tmpdir(), `cairn-b1-${stamp}.bundle`);
  execFileSync("git", ["-C", ROOT, "bundle", "create", bundle, "HEAD"], { stdio: "ignore" });
  put("env.cmd", ENV);
  scp(bundle, remote(win(B1, "cairn.bundle")));
  rmSync(bundle, { force: true });
  const has = ssh(`if exist ${win(REPO, ".git")} (echo yes) else (echo no)`).out === "yes";
  if (!has) ssh(`git clone --quiet --no-checkout ${win(B1, "cairn.bundle")} ${REPO}`, { timeoutMs: 600_000 });
  ssh(`cd /d ${REPO} && git fetch --quiet ${win(B1, "cairn.bundle")} HEAD && git checkout --quiet --force --detach ${head} && git clean -fdxq -e node_modules -e /apps/desktop/release`, { timeoutMs: 600_000 });
  const there = ssh(`cd /d ${REPO} && git rev-parse HEAD`).out;
  if (there !== head) throw new Error(`NARSIS is at ${there}, not ${head}`);
  say(`shipped ${head.slice(0, 7)} to ${REPO}`);
}

/** A long step (install, package) runs detached there too, so a dropped connection cannot end it half-way. */
async function step(name, what, command) {
  const t = Date.now();
  const code = await inDesktop(name, command, 2);
  if (code !== 0) throw new Error(`${what} failed there (exit ${code}); its log is ${join(local, `${name}.log`)}`);
  say(`${what}: done in ${Math.round((Date.now() - t) / 1000)} s`);
}

/**
 * Runs `command` inside marzb's desktop session as a scheduled task (Interactive principal, his own rights, no stored
 * password), holding the display awake while it runs (SetThreadExecutionState, as a video player does; nothing in
 * Windows' settings changes), and waits for its exit code. The task is removed afterwards, whatever happened.
 */
async function inDesktop(name, command, hours) {
  const done = win(B1, `${name}.done`);
  const log = win(B1, `${name}.log`);
  // `call`: pnpm is a .cmd, and a batch file run from a batch file without it never returns (the exit code was never written).
  put(`${name}.cmd`, [ENV, `call ${command} > "${log}" 2>&1`, `>"${done}" echo %ERRORLEVEL%`].join(NL));
  put(`${name}-run.ps1`, [
    "$sig = '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'",
    "$k = Add-Type -MemberDefinition $sig -Name Awake -Namespace B1 -PassThru",
    "[void]$k::SetThreadExecutionState([uint32]'0x80000003')",
    `$p = Start-Process -FilePath cmd.exe -ArgumentList '/c','${win(B1, `${name}.cmd`)}' -WindowStyle Hidden -PassThru`,
    "$p.WaitForExit()",
    "[void]$k::SetThreadExecutionState([uint32]'0x80000000')",
  ].join(NL));
  put(`${name}-tail.ps1`, `if (Test-Path '${log}') { Get-Content '${log}' | Select-String -Pattern '^\\[repeat\\]|Test Files|Tests ' | Select-Object -Last 1 | ForEach-Object { $_.Line } }`);
  ssh(`del /q "${done}" "${log}" 2>nul`, { ok: true });
  ps(`${name}-start`, [
    `$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ${win(B1, `${name}-run.ps1`)}'`,
    "$p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited",
    `$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours ${hours}) -MultipleInstances IgnoreNew`,
    `Register-ScheduledTask -TaskPath '${BS}Cairn${BS}' -TaskName '${name}' -Action $a -Principal $p -Settings $s -Force | Out-Null`,
    `Start-ScheduledTask -TaskPath '${BS}Cairn${BS}' -TaskName '${name}'`,
  ]);
  say(`${name}: started in marzb's desktop session (scheduled task ${BS}Cairn${BS}${name}); log ${log}`);
  const started = Date.now();
  let shown = "";
  let ended;
  try {
    for (;;) {
      await sleep(60_000);
      let r;
      try {
        r = ssh(`if exist "${done}" (type "${done}") else (echo running)`, { timeoutMs: 60_000 });
      } catch (error) {
        say(`check failed (${String(error.message).split("\n")[0]}); trying again in a minute`);
        continue;
      }
      const tail = ssh(`powershell -NoProfile -ExecutionPolicy Bypass -File ${win(B1, `${name}-tail.ps1`)}`, { ok: true }).out;
      if (tail && tail !== shown) say(`${name}, ${Math.round((Date.now() - started) / 60000)} min: ${tail}`);
      shown = tail;
      if (r.out !== "running") return Number(/-?\d+/.exec(r.out)?.[0] ?? NaN);
      // A task that ended without writing its exit code (it was stopped, or the step could not start) is a failure.
      const state = ps(`${name}-state`, [`(Get-ScheduledTask -TaskPath '${BS}Cairn${BS}' -TaskName '${name}' -ErrorAction SilentlyContinue).State`], { ok: true }).out;
      if (state && state !== "Running") {
        ended = (ended ?? 0) + 1;
        if (ended >= 2) {
          say(`${name}: the task is ${state} and wrote no exit code`);
          return -1;
        }
      }
    }
  } finally {
    ps(`${name}-stop`, [`Unregister-ScheduledTask -TaskPath '${BS}Cairn${BS}' -TaskName '${name}' -Confirm:$false -ErrorAction SilentlyContinue`], { ok: true });
    try {
      scp(remote(log), join(local, `${name}.log`));
    } catch {
      say("the run's log could not be copied back");
    }
  }
}

/** After the suite: nothing of ours left running there, and the suite's install gone with its traces. */
function leftovers() {
  const out = ps(
    "leftovers",
    [
      "$c = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*Ramin\\Cairn*' -and $_.ProcessId -ne $PID -and $_.Name -ne 'sshd.exe' -and $_.CommandLine -notlike '*leftovers.ps1*' } | ForEach-Object { $_.Name + ':' + $_.ProcessId }",
      "$u = Get-ChildItem HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -like 'Cairn*' } | ForEach-Object { $_.PSChildName }",
      "$l = Get-ChildItem (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'), (Join-Path $env:USERPROFILE 'Desktop') -Filter 'Cairn*' -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName }",
      "$t = Get-ScheduledTask -TaskPath '\\Cairn\\' -ErrorAction SilentlyContinue | ForEach-Object { $_.TaskName }",
      "$n = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -ge 7310 -and $_.LocalPort -le 7313 } | ForEach-Object { $_.LocalPort }",
      "'processes=' + ($c -join ',')",
      "'uninstall=' + ($u -join ',')",
      "'shortcuts=' + ($l -join ',')",
      "'tasks=' + ($t -join ',')",
      "'listeners=' + ($n -join ',')",
      "'appdataCairn=' + (Test-Path (Join-Path $env:APPDATA 'Cairn'))",
    ],
    { ok: true },
  ).out;
  writeFileSync(join(local, "leftovers.txt"), `${out}\n`);
  say(`after the run: ${out.replace(/\r?\n/g, "; ")}`);
  return !/processes=\S|uninstall=\S|shortcuts=\S|tasks=\S|listeners=\S|appdataCairn=True/.test(out);
}

/** The timing specs' own lines from a run's log ([p7] idle budget, [p2] the 5,000-event scroll, [b1]), for PROGRESS. */
function timings(dir) {
  const rows = [];
  for (const f of readdirSync(dir).filter((n) => /^run-\d+\.log$/.test(n))) {
    for (const line of readFileSync(join(dir, f), "utf8").split(/\r?\n/)) {
      if (/^\s*\[(p7|p2|b1)\] /.test(line)) rows.push(`${f}: ${line.trim().slice(0, 700)}`);
    }
  }
  return rows;
}

/** How many tests a run's JSON report holds. */
function countTests(file) {
  let n = 0;
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) n += (spec.tests ?? []).length;
    for (const x of suite.suites ?? []) walk(x);
  };
  try {
    for (const x of JSON.parse(readFileSync(file, "utf8")).suites ?? []) walk(x);
  } catch {
    return 0;
  }
  return n;
}

/** Every test that did not pass in a run's JSON report, as "file:line title (run-i: status)". */
function failures(dir) {
  const out = [];
  for (const f of readdirSync(dir).filter((n) => /^run-\d+\.json$/.test(n))) {
    const walk = (suite) => {
      for (const spec of suite.specs ?? []) {
        for (const t of spec.tests ?? []) {
          const last = t.results?.[t.results.length - 1];
          if (last?.status !== "passed" && last?.status !== "skipped") out.push(`${spec.file}:${spec.line} ${spec.title} (${f.replace(".json", "")}: ${last?.status ?? "not run"})`);
        }
      }
      for (const x of suite.suites ?? []) walk(x);
    };
    for (const x of JSON.parse(readFileSync(join(dir, f), "utf8")).suites ?? []) walk(x);
  }
  return out;
}

/** Specs whose numbers are of record on the build laptop only (BUILD-RULES "Whole runs on NARSIS"), with why. */
const OF_RECORD_HERE = JSON.parse(readFileSync(join(ROOT, "tests", "e2e", "narsis-of-record.json"), "utf8"));

const head = preflight();
ship(head);
if (!flags.has("--skip-install")) await step("install", "pnpm install", `pnpm install --frozen-lockfile --reporter=append-only && node tests${BS}e2e${BS}electron-binary.cjs`);
let code;
if (unit) {
  code = await inDesktop("unit", "pnpm test", 3);
  say(`pnpm test there ended with exit ${code}; log in ${local}`);
} else {
  // Without a package, the packages' own dist (the tests import them) is still built: the checkout's clean removes it.
  if (!flags.has("--skip-package")) await step("package", "pnpm package:test", "pnpm package:test");
  else await step("build", "pnpm build", "pnpm build");
  const dir = win("artifacts", "b1", `narsis-run-${stamp}`);
  const repeatExit = await inDesktop("e2e", [`set "CAIRN_REPEAT_DIR=${dir}"`, `node tests${BS}e2e${BS}repeat.mjs ${runs}${pwArgs.length ? ` -- ${pwArgs.join(" ")}` : ""}`].join(NL), 3 * runs + 2);
  const back = join(local, "repeat");
  try {
    scp(remote(win(REPO, dir)), back, true);
  } catch {
    say("the repeat's folder could not be copied back");
  }
  const table = existsSync(join(back, "table.md")) ? readFileSync(join(back, "table.md"), "utf8") : "(no table: the repeat did not finish)";
  const t = existsSync(back) ? timings(back) : [];
  writeFileSync(join(local, "timings.txt"), `${t.join("\n")}\n`);
  console.log(`\n${table}`);
  console.log(`\nTiming specs' numbers on NARSIS:\n${t.join("\n") || "(none printed)"}`);
  // The verdict: every test that did not pass, in any run; one of a spec of record on the build laptop only is shown
  // as such and does not fail the NARSIS run (BUILD-RULES). A run with no report is a failure.
  const failed = existsSync(back) ? failures(back) : [];
  const ours = failed.filter((f) => !OF_RECORD_HERE.some((o) => f.startsWith(o.file)));
  const theirs = failed.filter((f) => !ours.includes(f));
  if (OF_RECORD_HERE.length > 0) console.log(`\nOf record on the build laptop only (run here, numbers above, not judged here):\n${OF_RECORD_HERE.map((o) => `- ${o.file}: ${o.why}`).join("\n")}`);
  if (theirs.length > 0) console.log(`\nFailed here, of record on the build laptop only:\n${theirs.map((f) => `- ${f}`).join("\n")}`);
  if (ours.length > 0) console.log(`\nFailed:\n${ours.map((f) => `- ${f}`).join("\n")}`);
  // A run counts as reported only when its report holds tests (Playwright writes one with none when it cannot start).
  const reports = existsSync(back) ? readdirSync(back).filter((n) => /^run-\d+\.json$/.test(n) && countTests(join(back, n)) > 0).length : 0;
  code = reports === runs && ours.length === 0 ? 0 : 1;
  say(`verdict: the repeat exited ${repeatExit}; ${reports} / ${runs} runs reported, ${ours.length} failure(s) that count, ${theirs.length} of record on the build laptop only`);
}
const clean = leftovers();
say(`results in ${local}`);
if (!clean) say("something of the run was left on NARSIS: see leftovers.txt");
process.exit(code === 0 && clean ? 0 : 1);
