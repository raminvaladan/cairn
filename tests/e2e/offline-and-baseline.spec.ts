/**
 * Starts the installed app directly (no Playwright, no inspector), with every Chromium request sent to a dead proxy
 * and Chromium's own network log on. Proves no outbound request at startup (brief §7.1) and measures the §7.4
 * baseline: time to a usable screen and idle memory of all Cairn processes after 60 s.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { closeApp, launch, waitForLog } from "./app.js";
import { seededDataDir } from "./live.js";
import { recordMetric } from "./metrics.js";
import { INSTALLED_EXE } from "./paths.js";

function powershell(script: string): string {
  // Full path: Windows PowerShell's folder is not on PATH on every machine (it is not on the build laptop).
  const exe = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return execFileSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" });
}

interface ProcSample {
  pids: number[];
  workingSetBytes: number;
  privateBytes: number;
}

function cairnProcesses(): ProcSample {
  const exe = INSTALLED_EXE.replace(/'/g, "''");
  const json = powershell(
    `Get-Process -Name Cairn -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${exe}' } | Select-Object Id,WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress`,
  ).trim();
  const list = (json ? [JSON.parse(json)].flat() : []) as { Id: number; WorkingSet64: number; PrivateMemorySize64: number }[];
  return {
    pids: list.map((p) => p.Id),
    workingSetBytes: list.reduce((s, p) => s + p.WorkingSet64, 0),
    privateBytes: list.reduce((s, p) => s + p.PrivateMemorySize64, 0),
  };
}

/** TCP connections owned by these processes to anything but loopback. */
function remoteConnections(pids: number[]): string[] {
  if (pids.length === 0) return [];
  const out = powershell(
    `Get-NetTCPConnection -OwningProcess ${pids.join(",")} -ErrorAction SilentlyContinue | Where-Object { $_.RemoteAddress -notin @('127.0.0.1','::1','0.0.0.0','::') } | ForEach-Object { "$($_.RemoteAddress):$($_.RemotePort) $($_.State)" }; exit 0`,
  );
  return out.split(/\r?\n/).filter(Boolean);
}

function machineCondition(): { onMains: boolean | null; cpuLoadPercent: number | null } {
  const out = powershell(
    "$b=(Get-CimInstance -Namespace root/wmi -ClassName BatteryStatus -ErrorAction SilentlyContinue | Select-Object -First 1).PowerOnline; $c=(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; \"$b|$c\"",
  ).trim();
  const [b, c] = out.split("|");
  return { onMains: b === "True" ? true : b === "False" ? false : null, cpuLoadPercent: c ? Number(c) : null };
}

test("offline start: no outbound request, screen usable; idle memory after 60 s", async () => {
  test.setTimeout(240_000);
  const dataDir = mkdtempSync(join(tmpdir(), "cairn-e2e-offline-"));
  const netLog = join(dataDir, "netlog.json");
  const conditionAtStart = machineCondition();
  const spawnedAt = Date.now();
  const child = spawn(
    INSTALLED_EXE,
    [`--cairn-data-dir=${dataDir}`, `--log-net-log=${netLog}`, "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>"],
    { stdio: "ignore" },
  );
  try {
    const usable = await waitForLog(dataDir, "main", (l) => l["msg"] === "first ping answered");
    const usableWallMs = Date.now() - spawnedAt;
    const sinceProcessStartMs = (usable["data"] as { sinceProcessStartMs: number }).sinceProcessStartMs;

    const early = cairnProcesses();
    expect(early.pids.length).toBeGreaterThanOrEqual(3); // main, renderer, core (and Chromium's helpers)
    const earlyRemote = remoteConnections(early.pids);

    await new Promise((r) => setTimeout(r, 60_000));
    const idle = cairnProcesses();
    const idleRemote = remoteConnections(idle.pids);
    const conditionAtIdle = machineCondition();

    recordMetric("offlineStart", { usableWallMs, sinceProcessStartMs, conditionAtStart });
    recordMetric("idleAfter60s", { ...idle, processCount: idle.pids.length, conditionAtIdle });
    expect(sinceProcessStartMs, JSON.stringify(conditionAtStart)).toBeLessThanOrEqual(2_500);
    expect(earlyRemote).toEqual([]);
    expect(idleRemote).toEqual([]);
  } finally {
    // A normal close (WM_CLOSE) so Chromium finishes writing the net log.
    try {
      execFileSync("taskkill", ["/PID", String(child.pid)], { stdio: "ignore" });
    } catch {
      // already gone
    }
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) resolve();
      else child.once("exit", () => resolve());
      setTimeout(resolve, 15_000);
    });
  }

  expect(existsSync(netLog)).toBe(true);
  const log = JSON.parse(readFileSync(netLog, "utf8")) as {
    constants: { logEventTypes: Record<string, number> };
    events: { type: number; params?: { url?: string; host?: string } }[];
  };
  const typeName = new Map(Object.entries(log.constants.logEventTypes).map(([name, n]) => [n, name]));
  const types = log.events.map((e) => typeName.get(e.type) ?? String(e.type));
  // The capture is live: it saw the dead proxy being applied.
  expect(types).toContain("PROXY_CONFIG_CHANGED");
  // Nothing tried to go anywhere: no request job, no name lookup, no socket, no connect attempt.
  const network = types.filter((t) => /^(URL_REQUEST|HOST_RESOLVER|SOCKET|TCP_CONNECT|SSL_|HTTP_STREAM|PROXY_RESOLUTION|QUIC_SESSION$)/.test(t));
  recordMetric("netLogTypes", [...new Set(types)]);
  expect(network).toEqual([]);
  const urls = new Set<string>();
  for (const e of log.events) {
    const url = e.params?.url;
    if (url) urls.add(url);
    const host = e.params?.host;
    if (host) urls.add(`host:${host}`);
  }
  const outbound = [...urls].filter((u) => !u.startsWith("app://") && !u.startsWith("devtools://") && !u.startsWith("chrome://"));
  recordMetric("netLog", { events: log.events.length, distinctUrls: [...urls], outbound });
  expect(outbound).toEqual([]);
});

test("a 25,000-event session opens through its last message while offline", async () => {
  test.setTimeout(180_000);
  const { dataDir, sessionId, rows } = seededDataDir(25_000);
  let running: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    running = await launch(["--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>"], dataDir);
    const { app, page } = running;
    await app.evaluate(({ app: electronApp }) => {
      (electronApp as unknown as { emit(event: string, signal: string): void }).emit("cairn-network", "offline");
    });
    await expect(page.getByTestId("connection-state")).toHaveAttribute("data-state", "no_internet");
    await page.locator(`[data-testid="session-row"][data-session="${sessionId}"]`).click();
    await expect(page.getByTestId("session")).toHaveAttribute("data-session", sessionId);
    await expect(page.getByTestId("transcript").getByRole("article").last()).toHaveAttribute("aria-setsize", String(rows));
    await page.getByTestId("transcript").evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(page.getByTestId("transcript").getByRole("article").last()).toHaveAttribute("aria-posinset", String(rows));
    await expect(page.getByText("A note 24998.", { exact: true })).toBeVisible();
  } finally {
    if (running) await closeApp(running.app);
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  }
});
