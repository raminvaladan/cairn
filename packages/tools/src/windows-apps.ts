/** Narrow Windows desktop operations. Requests and results cross the PowerShell boundary as JSON. */
import { execFile as nodeExecFile, spawn, type ChildProcess } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { z } from "zod";
import { defineTool } from "./tool.js";

const identitySchema = z.strictObject({ pid: z.number().int().positive(), createdAt: z.string().datetime() });
const controlSchema = z.strictObject({ path: z.array(z.number().int().nonnegative()).max(24), name: z.string().max(512), automationId: z.string().max(256).optional() });
export const windowsAppRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("open"), executable: z.string().regex(/^[a-z]:\\[^<>:"|?*\r\n]+\.exe$/i, "Use a drive-letter absolute local .exe path.") }),
  z.strictObject({ action: z.literal("focus"), identity: identitySchema }),
  z.strictObject({ action: z.literal("inspect"), identity: identitySchema }),
  z.strictObject({ action: z.literal("invoke"), identity: identitySchema, control: controlSchema }),
  z.strictObject({ action: z.literal("close"), identity: identitySchema }),
  z.strictObject({ action: z.literal("closeAll"), identities: z.array(identitySchema).max(128) }),
]);
export type WindowsAppRequest = z.infer<typeof windowsAppRequestSchema>;

export interface WindowsApp {
  identity: { pid: number; createdAt: string };
  name: string;
  title: string;
  executable: string;
  sessionId: number;
}
export type WindowsAppResult =
  | { action: "list"; apps: WindowsApp[] }
  | { action: "open"; ok: boolean; pid?: number; message: string }
  | { action: "focus"; ok: boolean; message: string; foregroundPid?: number }
  | { action: "inspect"; ok: boolean; controls: Array<{ path: number[]; name: string; automationId: string; controlType: string; enabled: boolean; offscreen: boolean; invoke: boolean }> ; message: string }
  | { action: "invoke"; ok: boolean; message: string }
  | { action: "close"; ok: boolean; state: "closed" | "pending" | "not-found" | "identity-changed" | "failed"; message: string }
  | { action: "closeAll"; results: Array<{ identity: WindowsApp["identity"]; state: "closed" | "pending" | "not-found" | "identity-changed" | "failed"; message: string }> };

export interface WindowsAppRunner {
  (request: WindowsAppRequest, options: { timeoutMs: number; signal?: AbortSignal }): Promise<WindowsAppResult>;
}

export function makeWindowsAppsTool(runner: WindowsAppRunner) {
  return defineTool({
    name: "desktop_app",
    description: "Find apps open in your Windows session, open an executable, focus one, inspect its accessible controls, invoke a control, or ask selected apps to close normally. Close requests preserve Windows save prompts; a pending prompt is reported as pending. Use closeAll only for the exact eligible windows currently shown to you.",
    input: windowsAppRequestSchema,
    kind: "command",
    origin: "app",
    async run(request, _ctx) {
      try {
        const result = await runner(request, { timeoutMs: 15_000, signal: _ctx.signal });
        if (result.action !== request.action) return { kind: "result", ok: false, output: "Windows returned an unexpected result type." };
        const ok = result.action === "list" || (result.action === "open" && result.ok) || (result.action === "inspect" && result.ok) || (result.action === "focus" && result.ok) || (result.action === "invoke" && result.ok) || (result.action === "close" && result.ok) || (result.action === "closeAll" && result.results.every((item) => item.state === "closed"));
        return { kind: "result", ok, output: JSON.stringify(result) };
      } catch (error) {
        return { kind: "result", ok: false, output: `Windows app operation could not be verified: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  });
}

// This script is trusted, fixed application code. User-controlled data is supplied only as JSON on stdin.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8; $OutputEncoding = $utf8
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CairnWindow {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
}
'@
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$session = (Get-Process -Id $PID).SessionId
$excluded = @('Cairn','powershell','pwsh','cmd','conhost','wscript','cscript','System','Idle','Registry','smss','csrss','wininit','services','lsass','svchost','fontdrvhost','dwm','winlogon','sihost','taskhostw')
function Get-EligibleWindows {
  $apps = [System.Collections.Generic.List[object]]::new()
  foreach ($process in (Get-Process -ErrorAction SilentlyContinue)) {
    try {
      if ($process.Id -eq $PID -or $process.SessionId -ne $session -or $process.MainWindowHandle -eq 0 -or $process.ProcessName -in $excluded) { continue }
      $created = $process.StartTime.ToUniversalTime().ToString('o'); $path = $process.Path
      if (-not $created -or -not $path) { continue }
      $apps.Add([pscustomobject]@{ identity=[pscustomobject]@{pid=$process.Id; createdAt=$created}; name=$process.ProcessName; title=$process.MainWindowTitle; executable=$path; sessionId=$process.SessionId; handle=$process.MainWindowHandle })
    } catch { continue }
  }
  return $apps.ToArray()
}
function Match-Identity($item, $identity) {
  $item -and $item.identity.pid -eq [int]$identity.pid -and ([datetime]$item.identity.createdAt).ToUniversalTime().Ticks -eq ([datetime]$identity.createdAt).ToUniversalTime().Ticks
}
function Find-Target($identity) { Get-EligibleWindows | Where-Object { Match-Identity $_ $identity } | Select-Object -First 1 }
function Get-ControlPath($root, $path) {
  $element = $root; $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  foreach ($index in $path) {
    $child = $walker.GetFirstChild($element); for ($i = 0; $i -lt $index -and $child; $i++) { $child = $walker.GetNextSibling($child) }
    if (-not $child) { return $null }; $element = $child
  }
  return $element
}
function Get-Controls($root, $path, $depth) {
  if ($depth -gt 12 -or $script:controlCount -ge 400) { return }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker; $child = $walker.GetFirstChild($root); $index = 0
  while ($child -and $script:controlCount -lt 400) {
    $currentPath = @($path) + @($index); $script:controlCount++
    $patterns = [System.Windows.Automation.InvokePattern]::Pattern
    $canInvoke = $false
    try { $null=$child.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $canInvoke=$true } catch { $canInvoke=$false }
    $script:controls.Add([pscustomobject]@{path=$currentPath; name=[string]$child.Current.Name; automationId=[string]$child.Current.AutomationId; controlType=[string]$child.Current.ControlType.ProgrammaticName; enabled=[bool]$child.Current.IsEnabled; offscreen=[bool]$child.Current.IsOffscreen; invoke=[bool]$canInvoke})
    Get-Controls $child $currentPath ($depth + 1)
    $child = $walker.GetNextSibling($child); $index++
  }
}
switch ($request.action) {
  'list' {
    $apps = @(Get-EligibleWindows | ForEach-Object { [pscustomobject]@{identity=$_.identity; name=$_.name; title=$_.title; executable=$_.executable; sessionId=$_.sessionId} })
    [pscustomobject]@{action='list'; apps=$apps} | ConvertTo-Json -Depth 8 -Compress
  }
  'focus' {
    $item = Find-Target $request.identity
    if (-not $item) { [pscustomobject]@{action='focus'; ok=$false; message='The displayed app is no longer available or its process identity changed.'} | ConvertTo-Json -Compress; break }
    [void][CairnWindow]::SetForegroundWindow([IntPtr]$item.handle)
    Start-Sleep -Milliseconds 120
    $foregroundPid = [uint32]0; [void][CairnWindow]::GetWindowThreadProcessId([CairnWindow]::GetForegroundWindow(), [ref]$foregroundPid)
    [pscustomobject]@{action='focus'; ok=($foregroundPid -eq $item.identity.pid); message=$(if ($foregroundPid -eq $item.identity.pid) {'The target app is foreground.'} else {'Windows did not grant foreground focus.'}); foregroundPid=$foregroundPid} | ConvertTo-Json -Compress
  }
  'inspect' {
    $item = Find-Target $request.identity
    if (-not $item) { [pscustomobject]@{action='inspect'; ok=$false; controls=@(); message='The displayed app is no longer available or its process identity changed.'} | ConvertTo-Json -Depth 8 -Compress; break }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$item.handle); $script:controls=[System.Collections.Generic.List[object]]::new(); $script:controlCount=0
    Get-Controls $root @() 0
    [pscustomobject]@{action='inspect'; ok=$true; controls=@($script:controls); message='Accessible controls read from the target app window.'} | ConvertTo-Json -Depth 10 -Compress
  }
  'invoke' {
    $item = Find-Target $request.identity
    if (-not $item) { [pscustomobject]@{action='invoke'; ok=$false; message='The displayed app is no longer available or its process identity changed.'} | ConvertTo-Json -Compress; break }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$item.handle); $control=Get-ControlPath $root $request.control.path
    if (-not $control -or [string]$control.Current.Name -ne $request.control.name -or ($request.control.automationId -and [string]$control.Current.AutomationId -ne $request.control.automationId)) { [pscustomobject]@{action='invoke'; ok=$false; message='The accessible control changed since inspection; inspect again before invoking it.'} | ConvertTo-Json -Compress; break }
    $canInvoke=$false; try { $null=$control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $canInvoke=$true } catch { $canInvoke=$false }
    if (-not $control.Current.IsEnabled -or -not $canInvoke) { [pscustomobject]@{action='invoke'; ok=$false; message='The target control is disabled or has no invoke action.'} | ConvertTo-Json -Compress; break }
    try { $null=$control.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); [pscustomobject]@{action='invoke'; ok=$true; message='Windows UI Automation invoked the inspected control. The resulting app state was not independently verified.'} | ConvertTo-Json -Compress }
    catch { [pscustomobject]@{action='invoke'; ok=$false; message='Windows did not invoke the control: ' + $_.Exception.Message} | ConvertTo-Json -Compress }
  }
  'close' {
    $targets = @($request.identity)
  }
  'closeAll' { $targets = @($request.identities) }
  default { throw 'Unsupported action.' }
}
if ($request.action -in @('close','closeAll')) {
  $results = @()
  foreach ($identity in $targets) {
    $item = Get-EligibleWindows | Where-Object { Match-Identity $_ $identity } | Select-Object -First 1
    if (-not $item) { $results += [pscustomobject]@{identity=$identity; state='identity-changed'; message='The displayed process is no longer eligible or its identity changed.'}; continue }
    try { $process = Get-Process -Id $item.identity.pid -ErrorAction Stop; [void]$process.CloseMainWindow(); Start-Sleep -Milliseconds 250
      $stillThere = Get-EligibleWindows | Where-Object { Match-Identity $_ $identity } | Select-Object -First 1
      if (-not $stillThere) { $state='closed'; $message='The window closed.' } else { $state='pending'; $message='The app still has a window. A save prompt may be open, or it may not have responded; it was not forced closed.' }
    } catch { $state='failed'; $message='Windows could not confirm the close request: ' + $_.Exception.Message }
    $results += [pscustomobject]@{identity=$identity; state=$state; message=$message}
  }
  if ($request.action -eq 'close') { $one=$results[0]; [pscustomobject]@{action='close'; ok=($one.state -eq 'closed'); state=$one.state; message=$one.message} | ConvertTo-Json -Depth 8 -Compress }
  else { [pscustomobject]@{action='closeAll'; results=$results} | ConvertTo-Json -Depth 8 -Compress }
}
`;

const outputSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), apps: z.array(z.strictObject({ identity: identitySchema, name: z.string(), title: z.string(), executable: z.string(), sessionId: z.number().int() })) }),
  z.strictObject({ action: z.literal("open"), ok: z.boolean(), pid: z.number().int().optional(), message: z.string() }),
  z.strictObject({ action: z.literal("focus"), ok: z.boolean(), message: z.string(), foregroundPid: z.number().int().optional() }),
  z.strictObject({ action: z.literal("inspect"), ok: z.boolean(), controls: z.array(z.strictObject({ path: z.array(z.number().int().nonnegative()), name: z.string(), automationId: z.string(), controlType: z.string(), enabled: z.boolean(), offscreen: z.boolean(), invoke: z.boolean() })), message: z.string() }),
  z.strictObject({ action: z.literal("invoke"), ok: z.boolean(), message: z.string() }),
  z.strictObject({ action: z.literal("close"), ok: z.boolean(), state: z.enum(["closed", "pending", "not-found", "identity-changed", "failed"]), message: z.string() }),
  z.strictObject({ action: z.literal("closeAll"), results: z.array(z.strictObject({ identity: identitySchema, state: z.enum(["closed", "pending", "not-found", "identity-changed", "failed"]), message: z.string() })) }),
]);

export function makeWindowsAppRunner(deps: {
  execFile?: typeof nodeExecFile;
  platform?: NodeJS.Platform;
  powershellPath?: string;
} = {}): WindowsAppRunner {
  if ((deps.platform ?? process.platform) !== "win32") throw new Error("Windows app operations are available only on Windows.");
  const execFile = deps.execFile ?? nodeExecFile;
  return async (untrusted, { timeoutMs, signal }) => {
    const request = windowsAppRequestSchema.parse(untrusted);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) throw new Error("Invalid Windows app operation timeout.");
    if (request.action === "open") {
      const path = await realpath(request.executable);
      if (!/^[a-z]:\\.*\.exe$/i.test(path) || !(await stat(path)).isFile()) throw new Error("Choose an executable on a local drive.");
      signal?.throwIfAborted();
      return new Promise<WindowsAppResult>((resolve, reject) => {
        const child = spawn(path, [], { detached: true, stdio: "ignore" });
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve({ action: "open", ok: true, pid: child.pid!, message: "Windows started the requested executable. List windows to check whether it has opened." });
        });
      });
    }
    const executable = deps.powershellPath ?? `${process.env["SystemRoot"] ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    return new Promise((resolve, reject) => {
      const child = execFile(executable, ["-NoLogo", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", WINDOWS_SCRIPT], { windowsHide: true, timeout: timeoutMs, maxBuffer: 1_000_000, encoding: "utf8", ...(signal ? { signal } : {}) }, (error, stdout, stderr) => {
        if (error) { reject(new Error(`Windows app operation failed${stderr ? `: ${stderr.trim().slice(0, 1000)}` : `: ${error.message}`}`)); return; }
        try {
          const parsed = outputSchema.parse(JSON.parse(stdout.trim()));
          if (parsed.action !== request.action) throw new Error("Windows app operation returned the wrong result type.");
          resolve(parsed as WindowsAppResult);
        } catch (cause) { reject(new Error(`Windows app operation returned invalid data: ${cause instanceof Error ? cause.message : String(cause)}`)); }
      });
      // execFile does not interpolate these bytes into a command line; the fixed PowerShell script reads JSON stdin.
      (child as ChildProcess).stdin?.end(Buffer.from(JSON.stringify(request), "utf8"));
    });
  };
}
