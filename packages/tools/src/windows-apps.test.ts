import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { makeWindowsAppRunner, makeWindowsAppsTool, windowsAppRequestSchema } from "./windows-apps.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

describe("desktop_app structured requests", () => {
  it("rejects extra fields and malformed process identities", () => {
    expect(windowsAppRequestSchema.safeParse({ action: "list", command: "shutdown" }).success).toBe(false);
    expect(windowsAppRequestSchema.safeParse({ action: "close", identity: { pid: -1, createdAt: "yesterday" } }).success).toBe(false);
    expect(windowsAppRequestSchema.safeParse({ action: "open", executable: "C:\\Windows\\System32\\notepad.exe", arguments: ["anything"] }).success).toBe(false);
    expect(windowsAppRequestSchema.safeParse({ action: "open", executable: "\\\\server\\share\\app.exe" }).success).toBe(false);
  });

  it("can be constructed only for Windows", () => {
    expect(() => makeWindowsAppRunner({ platform: "linux" })).toThrow(/only on Windows/i);
  });

  it("uses the injectable runner and reports a pending save prompt as incomplete", async () => {
    const runner = vi.fn(async () => ({ action: "close" as const, ok: false, state: "pending" as const, message: "A save prompt remains open." }));
    const tool = makeWindowsAppsTool(runner);
    const result = await tool.run(
      { action: "close", identity: { pid: 4321, createdAt: "2026-01-02T03:04:05.000Z" } },
      toolCtx(makeServices([process.cwd()])),
    );
    expect(result).toMatchObject({ kind: "result", ok: false, output: expect.stringContaining("pending") });
    expect(runner).toHaveBeenCalledWith(expect.objectContaining({ action: "close" }), expect.objectContaining({ timeoutMs: 15_000 }));
  });

  it("reports an invoked action honestly when the native runner did not confirm success", async () => {
    const runner = vi.fn(async () => ({ action: "invoke" as const, ok: false, message: "Target control changed." }));
    const tool = makeWindowsAppsTool(runner);
    const result = await tool.run(
      { action: "invoke", identity: { pid: 4321, createdAt: "2026-01-02T03:04:05.000Z" }, control: { path: [0], name: "Save", automationId: "save" } },
      toolCtx(makeServices([process.cwd()])),
    );
    expect(result).toMatchObject({ kind: "result", ok: false, output: expect.stringContaining("Target control changed") });
  });
});

const fixtureRoot = mkdtempSync(join(tmpdir(), "cairn-desktop-fixture-"));
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 750));
  rmSync(fixtureRoot, { recursive: true, force: true, maxRetries: 30, retryDelay: 250 });
});

describe.skipIf(process.platform !== "win32")("desktop_app against disposable Windows UI", () => {
  it("lists a disposable form, reads and invokes a control, then sees its normal unsaved prompt", async () => {
    const appPath = join(fixtureRoot, "CairnDisposableForm.exe");
    const scriptPath = join(fixtureRoot, "build-fixture.ps1");
    const powershell = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    writeFileSync(scriptPath, String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Xaml
$source=@'
using System;
using System.Windows;
using System.Windows.Controls;
public sealed class CairnDisposableForm : Window {
  private readonly Label status = new Label { Content="Ready" };
  private readonly StackPanel prompt = new StackPanel { Visibility=Visibility.Collapsed };
  private bool dirty=false;
  public CairnDisposableForm() {
    Title="Cairn disposable UI fixture"; Width=420; Height=180;
    var panel=new StackPanel();
    var change=new Button { Content="Change value" };
    change.Click += (s,e) => { status.Content="Changed"; dirty=true; };
    prompt.Children.Add(new Label { Content="Save changes?" });
    var discard=new Button { Content="Discard" };
    discard.Click += (s,e) => { dirty=false; Dispatcher.BeginInvoke(new Action(Close)); };
    prompt.Children.Add(discard);
    panel.Children.Add(status); panel.Children.Add(change); panel.Children.Add(prompt);
    Content=panel;
    Closing += (s,e) => { if (dirty) { e.Cancel=true; prompt.Visibility=Visibility.Visible; } };
  }
  [STAThread] public static void Main() { new Application().Run(new CairnDisposableForm()); }
}
'@
$refs=@([System.Windows.Window].Assembly.Location,[System.Windows.UIElement].Assembly.Location,[System.Windows.DependencyObject].Assembly.Location,[System.Xaml.XamlReader].Assembly.Location)
Add-Type -OutputType WindowsApplication -OutputAssembly $env:CAIRN_FIXTURE_APP -ReferencedAssemblies $refs -TypeDefinition $source
`);
    const fixtureEnv = { ...process.env, CAIRN_FIXTURE_APP: appPath };
    execFileSync(powershell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath], { windowsHide: true, timeout: 30_000, env: fixtureEnv });

    const runner = makeWindowsAppRunner();
    let identity: { pid: number; createdAt: string } | undefined;
    try {
      const opened = await runner({ action: "open", executable: appPath }, { timeoutMs: 15_000 });
      expect(opened).toMatchObject({ action: "open", ok: true });
      const deadline = Date.now() + 10_000;
      let apps: Extract<Awaited<ReturnType<typeof runner>>, { action: "list" }> ["apps"] = [];
      while (Date.now() < deadline) {
        const listed = await runner({ action: "list" }, { timeoutMs: 15_000 });
        if (listed.action === "list") apps = listed.apps;
        const app = apps.find((item) => opened.action === "open" && item.identity.pid === opened.pid && item.executable.toLowerCase() === appPath.toLowerCase());
        if (app) { identity = app.identity; break; }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(identity, "disposable app window should be discoverable").toBeDefined();
      const inspect = await runner({ action: "inspect", identity: identity! }, { timeoutMs: 15_000 });
      expect(inspect.action).toBe("inspect");
      if (inspect.action !== "inspect") throw new Error("Wrong result for inspection.");
      expect(inspect.controls.some((control) => control.name === "Ready")).toBe(true);
      const change = inspect.controls.find((control) => control.name === "Change value");
      expect(change?.invoke, JSON.stringify(change)).toBe(true);
      const invoke = await runner({ action: "invoke", identity: identity!, control: { path: change!.path, name: change!.name, ...(change!.automationId ? { automationId: change!.automationId } : {}) } }, { timeoutMs: 15_000 });
      expect(invoke).toMatchObject({ action: "invoke", ok: true });
      const changed = await runner({ action: "inspect", identity: identity! }, { timeoutMs: 15_000 });
      expect(changed.action === "inspect" && changed.controls.some((control) => control.name === "Changed")).toBe(true);
      const close = await runner({ action: "close", identity: identity! }, { timeoutMs: 15_000 });
      expect(close).toMatchObject({ action: "close", ok: false, state: "pending" });
      const prompt = await runner({ action: "inspect", identity: identity! }, { timeoutMs: 15_000 });
      expect(prompt.action === "inspect" && prompt.controls.some((control) => control.name === "Save changes?")).toBe(true);
      if (prompt.action !== "inspect") throw new Error("Wrong result for save prompt inspection.");
      const discard = prompt.controls.find((control) => control.name === "Discard");
      expect(discard?.invoke).toBe(true);
      await runner({ action: "invoke", identity: identity!, control: { path: discard!.path, name: discard!.name, ...(discard!.automationId ? { automationId: discard!.automationId } : {}) } }, { timeoutMs: 15_000 });
    } finally {
      // Remove only the test's own disposable executable if a failing assertion left it running.
      execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", "Get-Process -Name CairnDisposableForm -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:CAIRN_FIXTURE_APP } | ForEach-Object { if (-not $_.WaitForExit(1500)) { $_.Kill(); $_.WaitForExit(3000) | Out-Null } }; exit 0"], { windowsHide: true, timeout: 8_000, env: fixtureEnv });
    }
  }, 90_000);
});
