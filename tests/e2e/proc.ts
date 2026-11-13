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

export const MiB = (b: number): number => Math.round((b / 1024 / 1024) * 10) / 10;
