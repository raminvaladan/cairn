/**
 * S1: what a run leaves behind. After the last test: Cairn processes of the build under test still running, Cairn's
 * ports (7310–7313) still listening, and whether the person's own data folder (`%APPDATA%/Cairn`) was written during
 * the run. Between tests the same check is `expectCleanMachine` in app.ts, run inside the test before its app starts:
 * a reporter runs beside the worker, so a look from here at a test's start can see that test's own app (S1 found it
 * did). Writes `test-results/isolation.json`; the repeat script keeps it per run.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Reporter } from "@playwright/test/reporter";
import { INSTALLED_EXE, ROOT } from "./paths.js";

interface Look {
  at: string;
  cairnPids: number[];
  ports: { port: number; pid: number }[];
}

function look(at: string): Look {
  const exe = join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const path = INSTALLED_EXE.replace(/'/g, "''");
  let out: string;
  try {
    out = execFileSync(
      exe,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$c = @(Get-Process -Name Cairn -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${path}' } | ForEach-Object { $_.Id }); ` +
          `$p = @(Get-NetTCPConnection -State Listen -LocalPort 7310,7311,7312,7313 -ErrorAction SilentlyContinue | ForEach-Object { "$($_.LocalPort):$($_.OwningProcess)" }); ` +
          `"$($c -join ',')|$($p -join ',')"`,
      ],
      { encoding: "utf8" },
    ).trim();
  } catch {
    out = "|";
  }
  const [c = "", p = ""] = out.split("|");
  return {
    at,
    cairnPids: c.split(",").filter(Boolean).map(Number),
    ports: p
      .split(",")
      .filter(Boolean)
      .map((s) => {
        const [port, pid] = s.split(":");
        return { port: Number(port), pid: Number(pid) };
      }),
  };
}

const personal = join(process.env["APPDATA"] ?? "", "Cairn");
/** The newest write among the files an app started on that folder always touches (Chromium's Preferences, the database). */
const mtime = (): number | null => {
  const times = ["", "Preferences", "cairn.db", "cairn.db-shm", "cairn.db-wal", "Local State"].map((f) => join(personal, f)).filter((p) => existsSync(p)).map((p) => statSync(p).mtimeMs);
  return times.length ? Math.max(...times) : null;
};

export default class IsolationReporter implements Reporter {
  private readonly personalBefore = mtime();

  onEnd(): void {
    const after = look("after the last test");
    const personalAfter = mtime();
    const report = {
      leftAfterTheRun: after,
      clean: after.cairnPids.length === 0 && after.ports.length === 0,
      personalDataFolder: { path: personal, writtenDuringRun: personalAfter !== this.personalBefore, before: this.personalBefore, after: personalAfter },
    };
    mkdirSync(join(ROOT, "test-results"), { recursive: true });
    writeFileSync(join(ROOT, "test-results", "isolation.json"), `${JSON.stringify(report, null, 2)}\n`);
    const ports = after.ports.map((p) => `${p.port} (pid ${p.pid})`).join(", ") || "none";
    console.log(`[isolation] after the run: Cairn processes ${after.cairnPids.join(", ") || "none"}, ports ${ports}; the person's data folder was ${report.personalDataFolder.writtenDuringRun ? "WRITTEN" : "not written"} during the run`);
  }
}
