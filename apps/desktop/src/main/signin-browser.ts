import childProcess from "node:child_process";
import { stat } from "node:fs/promises";
import { win32 } from "node:path";

const browsers = [
  { executable: "chrome.exe", directory: "Google\\Chrome\\Application" },
  { executable: "firefox.exe", directory: "Mozilla Firefox" },
];

function localAbsolute(path: string): boolean {
  return /^[a-z]:[\\/]/i.test(path);
}

async function* browserPaths(executable: string, directory: string, env: NodeJS.ProcessEnv): AsyncGenerator<string> {
  for (const root of [env["LOCALAPPDATA"], env["ProgramW6432"], env["ProgramFiles"], env["ProgramFiles(x86)"]]) {
    if (root && localAbsolute(root)) yield win32.join(root, directory, executable);
  }
  const windows = env["SystemRoot"];
  if (!windows || !localAbsolute(windows)) return;
  const reg = win32.join(windows, "System32", "reg.exe");
  // App Paths stores the executable alone. Query both registry views for custom installations.
  for (const hive of ["HKCU", "HKLM"]) {
    for (const view of ["/reg:64", "/reg:32"]) {
      const key = `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${executable}`;
      const output = await new Promise<string>((resolve) => {
        childProcess.execFile(reg, ["query", key, "/ve", view], { shell: false, windowsHide: true, timeout: 2000 },
          (error, stdout) => resolve(error ? "" : stdout));
      });
      const path = /^\s+[^\r\n]+?\s+REG_SZ\s+([^\r\n]+)$/m.exec(output)?.[1]?.trim();
      if (path) yield path;
    }
  }
}

async function launch(executable: string, url: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const browser = childProcess.spawn(executable, [url], { shell: false, detached: true, stdio: "ignore" });
    browser.once("error", reject);
    browser.once("spawn", () => {
      browser.unref();
      resolve();
    });
  });
}

/** Open an UpFork authorization URL already validated by main's external-link handler. */
export async function openUpForkSignIn(
  url: string,
  openDefault: (address: string) => Promise<void>,
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (platform === "win32") {
    const attempted = new Set<string>();
    for (const { executable, directory } of browsers) {
      for await (const candidate of browserPaths(executable, directory, env)) {
        if (!localAbsolute(candidate) || win32.basename(candidate).toLowerCase() !== executable) continue;
        const path = win32.normalize(candidate);
        if (attempted.has(path.toLowerCase())) continue;
        attempted.add(path.toLowerCase());
        try {
          if (!(await stat(path)).isFile()) continue;
          await launch(path, url);
          return;
        } catch {
          // An uninstalled or unlaunchable browser must not prevent the next choice.
        }
      }
    }
  }
  await openDefault(url);
}
