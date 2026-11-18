/**
 * B1's experiments on the idle budget (Part A items 3 and 4), kept as probes: they measure and print, they assert
 * nothing about the product. `pnpm test:e2e:probe -g "B1"` with CAIRN_E2E_EXE on an unpacked build, on mains.
 *
 * - CAIRN_B1_EXP=cursor: does a cursor resting over the window keep the GPU process at its upper level? Launches with a
 *   120-event session, raised and kept on top WITHOUT the pass-through (so the page really sees the hover, as a
 *   person's window does), the cursor parked at the window's middle or away from it, alternating; nothing attached.
 * - CAIRN_B1_EXP=focus: the same, the window given the keyboard (foreground) or not, the cursor away.
 * - CAIRN_B1_EXP=change: the app changes its own window once, 3 s after it is shown (CAIRN_B1_WINDOW_CHANGE=<kind>
 *   in the app), against no change; the window untouched from outside; frames captured around the change. The app's
 *   side of it was a temporary hook in main's `ready-to-show`, removed when the change was dropped (PROGRESS B1 has
 *   its code and why it was dropped); put it back to run this again. `tests/e2e/b1-frames-diff.py` reads the frames.
 * - CAIRN_B1_EXP=caret: one launch, the GPU process read with the page's focus as launched, blurred, then on the composer.
 *
 * Each launch prints one `[b1]` line: the GPU process and the total (private MiB) at 60 s, the window's facts in each
 * of 6 samples 5 s apart, the CPU seconds of each process over those 30 s, and the machine's load.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "@playwright/test";
import { bounded, expectCleanMachine, expectNoCairnProcesses, waitForLog } from "./app.js";
import { seededDataDir } from "./live.js";
import { INSTALLED_EXE, ROOT } from "./paths.js";
import { MiB, cairnProcesses, keepOnTop, parkCursor, powershell, windowFacts } from "./proc.js";

const EXP = process.env["CAIRN_B1_EXP"] ?? "";
const N = Number(process.env["CAIRN_B1_N"] ?? 10);
const SHOTS = join(ROOT, "artifacts", "b1", "frames");

const load = () => Number(powershell("(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average").trim());
const mains = () => powershell("(Get-CimInstance Win32_Battery).BatteryStatus").trim();

/** Gives the window the keyboard from outside, the way a person's click would (an Alt tap first: Windows lets the process holding the last input set the foreground). */
function foreground(mainPid: number): void {
  powershell(
    [
      "Add-Type -Name Fg -Namespace B1 -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(System.IntPtr h); [DllImport(\"user32.dll\")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);'",
      `$h = (Get-Process -Id ${mainPid}).MainWindowHandle`,
      "[B1.Fg]::keybd_event(0x12, 0, 0, [System.UIntPtr]::Zero); [B1.Fg]::keybd_event(0x12, 0, 2, [System.UIntPtr]::Zero)",
      "[void][B1.Fg]::SetForegroundWindow($h)",
    ].join("; "),
  );
}

/**
 * Captures the app's window `count` times, as fast as PowerShell can, from `startAt` (epoch ms) on, to PNG files (what
 * the person would see on screen). Started at once and left waiting, so PowerShell's own start-up (1–2 s) is not lost.
 */
function burst(mainPid: number, dir: string, count: number, startAt: number): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const script = [
    "Add-Type -AssemblyName System.Drawing",
    "Add-Type -Name Cap -Namespace B1 -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; } [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware(); [DllImport(\"user32.dll\")] public static extern bool GetWindowRect(System.IntPtr h, out R r);'",
    "[void][B1.Cap]::SetProcessDPIAware()",
    `$h = (Get-Process -Id ${mainPid}).MainWindowHandle; $r = New-Object B1.Cap+R; [void][B1.Cap]::GetWindowRect($h, [ref]$r); $w = $r.r - $r.l; $hh = $r.b - $r.t`,
    `while ([DateTimeOffset]::Now.ToUnixTimeMilliseconds() -lt ${startAt}) { Start-Sleep -Milliseconds 5 }`,
    `$bmps = @(); $times = @(); for ($i = 0; $i -lt ${count}; $i++) { $b = New-Object System.Drawing.Bitmap $w, $hh; $g = [System.Drawing.Graphics]::FromImage($b); $g.CopyFromScreen($r.l, $r.t, 0, 0, $b.Size); $g.Dispose(); $bmps += $b; $times += [DateTimeOffset]::Now.ToUnixTimeMilliseconds() }`,
    `for ($i = 0; $i -lt $bmps.Count; $i++) { $bmps[$i].Save((Join-Path '${dir.replace(/'/g, "''")}' ('f{0:D3}-{1}.png' -f $i, $times[$i])), [System.Drawing.Imaging.ImageFormat]::Png); $bmps[$i].Dispose() }`,
  ].join("; ");
  const exe = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve) => spawn(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "ignore" }).on("exit", () => resolve()));
}

/** One DevTools call to the main window's page, then the socket is closed (as budgets.spec.ts does for its collection). */
async function devtools(port: number, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
  const page = list.find((t) => t.type === "page" && t.url.startsWith("app://cairn/index.html"));
  if (!page) throw new Error("no main window");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("socket"));
    });
    return await new Promise((resolve) => {
      ws.onmessage = (m) => {
        const msg = JSON.parse(String(m.data)) as { id?: number; result?: unknown };
        if (msg.id === 1) resolve(msg.result);
      };
      ws.send(JSON.stringify({ id: 1, method, params }));
    });
  } finally {
    ws.close();
  }
}

async function one(label: string, dataDir: string, o: { env?: Record<string, string>; raise: boolean; passThrough: boolean; cursor?: "over" | "away"; focus?: boolean; frames?: string }) {
  await bounded("nothing left by an earlier test", 30_000, expectCleanMachine);
  const child = spawn(INSTALLED_EXE, [`--cairn-data-dir=${dataDir}`], { stdio: "ignore", env: { ...process.env, ...o.env } });
  const pid = child.pid ?? 0;
  try {
    await bounded(`${label}: first ping`, 40_000, () => waitForLog(dataDir, "main", (l) => l["msg"] === "first ping answered"));
    let facts = windowFacts(pid);
    for (let i = 0; i < 20 && !facts.found; i++) {
      await new Promise((r) => setTimeout(r, 250));
      facts = windowFacts(pid);
    }
    // The keyboard given at once: what a person's own launch from the Start menu gives the window.
    if (o.focus) foreground(pid);
    if (o.frames) {
      // The change comes 3 s after the window is shown (logged then, in both arms); capture from 2.5 s on, past it.
      const shown = await bounded(`${label}: shown`, 20_000, () => waitForLog(dataDir, "main", (l) => l["msg"] === "b1 window shown"));
      // Frames from 2.7 s after it was shown (the change is at 3.0 s), each named with its time, to compare with the log.
      await burst(pid, o.frames, 60, Date.parse(String(shown["ts"])) + 2700);
    }
    if (o.raise) keepOnTop(pid, true, o.passThrough);
    facts = windowFacts(pid);
    if (o.cursor === "over") parkCursor((facts.rect.left + facts.rect.right) / 2, (facts.rect.top + facts.rect.bottom) / 2);
    // "Away": a point of the screen outside the window (its left edge's left, or the screen's top-left corner).
    if (o.cursor === "away") parkCursor(facts.rect.left > 40 ? facts.rect.left - 20 : 5, facts.rect.top > 40 ? 5 : Math.max(5, facts.rect.bottom + 20));
    const since = Date.now();
    await new Promise((r) => setTimeout(r, Math.max(0, 30_000 - (Date.now() - since))));
    const before = cairnProcesses(INSTALLED_EXE);
    const samples: { over: boolean; fg: boolean; visible: boolean; gpu: number }[] = [];
    for (let i = 0; i < 6; i++) {
      const f = windowFacts(pid);
      const gpu = MiB(cairnProcesses(INSTALLED_EXE).find((p) => p.role === "gpu-process")?.privateBytes ?? 0);
      samples.push({ over: f.cursorOver, fg: f.foreground, visible: f.visible && !f.minimized, gpu });
      await new Promise((r) => setTimeout(r, 5000));
    }
    const after = cairnProcesses(INSTALLED_EXE);
    const cpu: Record<string, number> = {};
    for (const p of after) cpu[p.role] = Math.round(((cpu[p.role] ?? 0) + p.cpuSeconds - (before.find((b) => b.pid === p.pid)?.cpuSeconds ?? 0)) * 100) / 100;
    const gpu = MiB(after.find((p) => p.role === "gpu-process")?.privateBytes ?? 0);
    const total = MiB(after.reduce((n, p) => n + p.privateBytes, 0));
    const line = { label, gpu, total, withoutGpu: Math.round((total - gpu) * 10) / 10, samples, cpuSecondsOver30s: cpu, load: load(), battery: mains() };
    console.log(`[b1] ${JSON.stringify(line)}`);
    return line;
  } finally {
    if (pid) keepOnTop(pid, false);
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* gone */
    }
    await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  }
}

const gpuNow = () => MiB(cairnProcesses(INSTALLED_EXE).find((p) => p.role === "gpu-process")?.privateBytes ?? 0);
const totalNow = () => MiB(cairnProcesses(INSTALLED_EXE).reduce((n, p) => n + p.privateBytes, 0));

/**
 * CAIRN_B1_EXP=caret: in one launch (window on screen with the keyboard, nothing attached between readings), the GPU
 * process at 60 s; then the page's focused element blurred (no caret blinking anywhere) and read again 45 s later; then
 * the composer focused again and read 45 s later. One DevTools call per change, the socket closed at once.
 */
async function caret(label: string, dataDir: string) {
  await bounded("nothing left by an earlier test", 30_000, expectCleanMachine);
  const child = spawn(INSTALLED_EXE, [`--cairn-data-dir=${dataDir}`, "--remote-debugging-port=0"], { stdio: ["ignore", "ignore", "pipe"] });
  let port = 0;
  child.stderr?.on("data", (d: Buffer) => {
    const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(String(d));
    if (m) port = Number(m[1]);
  });
  const pid = child.pid ?? 0;
  try {
    await bounded(`${label}: first ping`, 40_000, () => waitForLog(dataDir, "main", (l) => l["msg"] === "first ping answered"));
    await new Promise((r) => setTimeout(r, 60_000));
    const f0 = windowFacts(pid);
    const a = { gpu: gpuNow(), total: totalNow(), fg: f0.foreground, visible: f0.visible };
    const focused = (await devtools(port, "Runtime.evaluate", { expression: "(() => { const e = document.activeElement; const d = e ? `${e.tagName}${e.getAttribute('data-testid') ? '#' + e.getAttribute('data-testid') : ''}` : 'none'; e?.blur?.(); return d; })()", returnByValue: true })) as { result?: { value?: string } };
    await new Promise((r) => setTimeout(r, 45_000));
    const f1 = windowFacts(pid);
    const b = { gpu: gpuNow(), total: totalNow(), fg: f1.foreground, visible: f1.visible };
    const refocused = (await devtools(port, "Runtime.evaluate", { expression: "(() => { const t = document.querySelector('textarea'); t?.focus(); return document.activeElement?.tagName ?? 'none'; })()", returnByValue: true })) as { result?: { value?: string } };
    await new Promise((r) => setTimeout(r, 45_000));
    const f2 = windowFacts(pid);
    const c = { gpu: gpuNow(), total: totalNow(), fg: f2.foreground, visible: f2.visible };
    const line = { label, focusedAtStart: focused.result?.value, atStart: a, blurred: b, refocused: { ...c, element: refocused.result?.value }, load: load(), battery: mains() };
    console.log(`[b1] ${JSON.stringify(line)}`);
  } finally {
    try {
      execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      /* gone */
    }
    await bounded("no Cairn process left", 20_000, expectNoCairnProcesses);
  }
}

test("B1 experiment", async () => {
  test.skip(EXP === "", "set CAIRN_B1_EXP");
  test.setTimeout(N * 2 * 180_000);
  const seeded = () => seededDataDir(120).dataDir;
  for (let i = 1; i <= N; i++) {
    if (EXP === "caret") {
      await caret(`caret-${i}`, seeded());
    } else if (EXP === "cursor") {
      // Alternating, so a drift of the machine spreads over both.
      for (const cursor of (i % 2 ? ["over", "away"] : ["away", "over"]) as ("over" | "away")[]) await one(`cursor-${cursor}-${i}`, seeded(), { raise: true, passThrough: false, cursor });
    } else if (EXP === "focus") {
      for (const focus of i % 2 ? [true, false] : [false, true]) await one(`focus-${focus ? "yes" : "no"}-${i}`, seeded(), { raise: true, passThrough: true, cursor: "away", focus });
    } else if (EXP === "change") {
      const kind = process.env["CAIRN_B1_CHANGE_KIND"] ?? "resize";
      const focus = process.env["CAIRN_B1_FOCUS"] === "1";
      for (const on of i % 2 ? [true, false] : [false, true])
        await one(`change-${on ? kind : "none"}-${i}`, seeded(), { raise: false, passThrough: true, focus, env: { CAIRN_B1_WINDOW_CHANGE: on ? kind : "none" }, ...(i <= 3 ? { frames: join(SHOTS, `${on ? kind : "none"}-${i}`) } : {}) });
    }
  }
});
