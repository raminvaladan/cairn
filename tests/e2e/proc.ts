/**
 * The app's processes as Windows sees them (P7, brief §7.4/§7.6 budgets): each Cairn.exe process with its Chromium
 * role (browser = main, renderer, gpu-process, utility with its sub-type: the core, the network service), its private
 * memory, working set and CPU time. Read with one PowerShell call through CIM, which has the command line.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export interface CairnProcess {
  pid: number;
  role: string;
  privateBytes: number;
  workingSetBytes: number;
  cpuSeconds: number;
}

export function powershell(script: string): string {
  // Full path: Windows PowerShell's folder is not on PATH on every machine (it is not on the build laptop).
  const exe = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return execFileSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" });
}

/** The role of a Chromium/Electron process from its command line. */
export function roleOf(commandLine: string): string {
  const type = /--type=([\w-]+)/.exec(commandLine)?.[1];
  if (!type) return "main";
  if (type === "utility") {
    const sub = /--utility-sub-type=([\w.-]+)/.exec(commandLine)?.[1] ?? "";
    if (/node\.mojom/i.test(sub) || /Cairn Core/i.test(commandLine)) return "utility: core";
    if (/network/i.test(sub)) return "utility: network";
    return `utility: ${sub || "other"}`;
  }
  return type;
}

export function cairnProcesses(exe: string): CairnProcess[] {
  const path = exe.replace(/'/g, "''");
  const json = powershell(
    `$p = Get-CimInstance Win32_Process -Filter "Name='Cairn.exe'" | Where-Object { $_.ExecutablePath -eq '${path}' }; ` +
      `$p | ForEach-Object { $g = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; [pscustomobject]@{ pid = $_.ProcessId; cmd = $_.CommandLine; priv = $_.PrivatePageCount; ws = $_.WorkingSetSize; cpu = if ($g) { $g.TotalProcessorTime.TotalSeconds } else { 0 } } } | ConvertTo-Json -Compress`,
  ).trim();
  const list = (json ? [JSON.parse(json)].flat() : []) as { pid: number; cmd: string; priv: number; ws: number; cpu: number }[];
  return list.map((p) => ({ pid: p.pid, role: roleOf(p.cmd ?? ""), privateBytes: Number(p.priv), workingSetBytes: Number(p.ws), cpuSeconds: Number(p.cpu) }));
}

/**
 * S1: puts the app's window on top of every other window (or lets it go), from outside the app, so nothing is attached
 * to it: Win32 SetWindowPos on the main process's window, with HWND_TOPMOST / HWND_NOTOPMOST, no move, no resize,
 * shown. Returns the window's state as Windows reports it: whether a window handle was found, iconic (minimised) and
 * visible.
 */
export function keepOnTop(mainPid: number, on: boolean, passThrough = true): { found: boolean; minimized: boolean; visible: boolean } {
  const out = powershell(
    [
      "Add-Type -Name Top -Namespace S1 -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetWindowPos(System.IntPtr h, System.IntPtr after, int x, int y, int cx, int cy, uint flags); [DllImport(\"user32.dll\")] public static extern bool IsIconic(System.IntPtr h); [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(System.IntPtr h); [DllImport(\"user32.dll\")] public static extern bool ShowWindow(System.IntPtr h, int cmd); [DllImport(\"user32.dll\")] public static extern System.IntPtr GetWindowLongPtr(System.IntPtr h, int i); [DllImport(\"user32.dll\")] public static extern System.IntPtr SetWindowLongPtr(System.IntPtr h, int i, System.IntPtr v); [DllImport(\"user32.dll\")] public static extern bool SetLayeredWindowAttributes(System.IntPtr h, uint key, byte alpha, uint flags);'",
      `$h = (Get-Process -Id ${mainPid} -ErrorAction SilentlyContinue).MainWindowHandle`,
      "if (-not $h -or $h -eq [System.IntPtr]::Zero) { 'none' } else {",
      // A window the desktop minimised (S1 met one: something on the desktop minimised it at launch) is restored first.
      ...(on ? ["if ([S1.Top]::IsIconic($h)) { [void][S1.Top]::ShowWindow($h, 9); Start-Sleep -Milliseconds 300 }"] : []),
      // The person's mouse passes through, as in every other e2e window (Electron's setIgnoreMouseEvents sets the same
      // two styles on Windows): WS_EX_LAYERED | WS_EX_TRANSPARENT, kept fully opaque. S1's final run 3 met the reason:
      // a window kept on top in the middle of the screen for minutes takes the person's hovers and wheel.
      ...(on && passThrough
        ? [
            "$s = [S1.Top]::GetWindowLongPtr($h, -20).ToInt64() -bor 0x80020",
            "[void][S1.Top]::SetWindowLongPtr($h, -20, [System.IntPtr]$s); [void][S1.Top]::SetLayeredWindowAttributes($h, 0, 255, 2)",
          ]
        : []),
      `[void][S1.Top]::SetWindowPos($h, [System.IntPtr](${on ? -1 : -2}), 0, 0, 0, 0, 0x0043);`,
      "\"$([S1.Top]::IsIconic($h))|$([S1.Top]::IsWindowVisible($h))\" }",
    ].join("; "),
  ).trim();
  if (out === "none" || !out.includes("|")) return { found: false, minimized: false, visible: false };
  const [iconic, visible] = out.split("|");
  return { found: true, minimized: iconic === "True", visible: visible === "True" };
}

/** S1: where the mouse is, and whether it is over the app's window: a reading taken while it was is marked. */
export function cursorOverWindow(mainPid: number): boolean {
  const out = powershell(
    [
      "Add-Type -Name Cur -Namespace S1 -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; } [DllImport(\"user32.dll\")] public static extern bool GetCursorPos(out System.Drawing.Point p); [DllImport(\"user32.dll\")] public static extern bool GetWindowRect(System.IntPtr h, out R r); [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware();' -ReferencedAssemblies System.Drawing",
      "[void][S1.Cur]::SetProcessDPIAware()",
      `$h = (Get-Process -Id ${mainPid} -ErrorAction SilentlyContinue).MainWindowHandle`,
      "$p = New-Object System.Drawing.Point; [void][S1.Cur]::GetCursorPos([ref]$p); $r = New-Object S1.Cur+R; [void][S1.Cur]::GetWindowRect($h, [ref]$r)",
      "($p.X -ge $r.l -and $p.X -lt $r.r -and $p.Y -ge $r.t -and $p.Y -lt $r.b)",
    ].join("; "),
  ).trim();
  return out === "True";
}

export const MiB =(b: number): number => Math.round((b / 1024 / 1024) * 10) / 10;

export interface WindowFacts {
  found: boolean;
  minimized: boolean;
  visible: boolean;
  /** The app's window is the foreground window (it has the keyboard). */
  foreground: boolean;
  cursorOver: boolean;
  rect: { left: number; top: number; right: number; bottom: number };
  cursor: { x: number; y: number };
}

const FACTS_TYPE =
  "Add-Type -Name Facts -Namespace B1 -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; } [StructLayout(LayoutKind.Sequential)] public struct P { public int x, y; } [DllImport(\"user32.dll\")] public static extern bool GetCursorPos(out P p); [DllImport(\"user32.dll\")] public static extern bool SetCursorPos(int x, int y); [DllImport(\"user32.dll\")] public static extern bool GetWindowRect(System.IntPtr h, out R r); [DllImport(\"user32.dll\")] public static extern System.IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern bool IsIconic(System.IntPtr h); [DllImport(\"user32.dll\")] public static extern bool IsWindowVisible(System.IntPtr h); [DllImport(\"user32.dll\")] public static extern bool SetProcessDPIAware();'";

/**
 * B1: the app's window as Windows reports it, read only (nothing is changed): shown, minimised, whether it is the
 * foreground window, its rectangle, and where the cursor is. Physical pixels (the reading process is DPI-aware).
 */
export function windowFacts(mainPid: number): WindowFacts {
  const out = powershell(
    [
      FACTS_TYPE,
      "[void][B1.Facts]::SetProcessDPIAware()",
      `$h = (Get-Process -Id ${mainPid} -ErrorAction SilentlyContinue).MainWindowHandle`,
      "if (-not $h -or $h -eq [System.IntPtr]::Zero) { 'none' } else {",
      "$r = New-Object B1.Facts+R; [void][B1.Facts]::GetWindowRect($h, [ref]$r); $p = New-Object B1.Facts+P; [void][B1.Facts]::GetCursorPos([ref]$p)",
      "'{0}|{1}|{2}|{3}|{4}|{5}|{6}|{7}|{8}' -f [B1.Facts]::IsIconic($h), [B1.Facts]::IsWindowVisible($h), ([B1.Facts]::GetForegroundWindow() -eq $h), $r.l, $r.t, $r.r, $r.b, $p.x, $p.y }",
    ].join("; "),
  ).trim();
  if (out === "none" || !out.includes("|")) return { found: false, minimized: false, visible: false, foreground: false, cursorOver: false, rect: { left: 0, top: 0, right: 0, bottom: 0 }, cursor: { x: 0, y: 0 } };
  const [iconic, visible, fg, l, t, r, b, x, y] = out.split("|");
  const rect = { left: Number(l), top: Number(t), right: Number(r), bottom: Number(b) };
  const cursor = { x: Number(x), y: Number(y) };
  const cursorOver = cursor.x >= rect.left && cursor.x < rect.right && cursor.y >= rect.top && cursor.y < rect.bottom;
  return { found: true, minimized: iconic === "True", visible: visible === "True", foreground: fg === "True", cursorOver, rect, cursor };
}

/** B1: moves the mouse cursor to a point (physical pixels). Only the budget experiments and their check do this. */
export function parkCursor(x: number, y: number): void {
  powershell([FACTS_TYPE, "[void][B1.Facts]::SetProcessDPIAware()", `[void][B1.Facts]::SetCursorPos(${Math.round(x)}, ${Math.round(y)})`].join("; "));
}
