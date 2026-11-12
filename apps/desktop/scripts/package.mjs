// Runs electron-builder for the Windows installer and portable build (D-P1-09).
//
// electron-builder 26.18 lists dependencies by spawning `powershell.exe -EncodedCommand …` on Windows, found through
// PATH. Windows PowerShell lives in %SystemRoot%\System32\WindowsPowerShell\v1.0 on every Windows install, but that
// folder is not always on PATH (it is not on this build laptop), and then packaging fails with
// "spawn powershell.exe ENOENT" (docs/LESSONS.md P1.2). Add the standard folder when it is missing.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const env = { ...process.env };

if (process.platform === "win32") {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const psDir = join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0");
  const parts = (env[key] ?? "").split(delimiter);
  if (existsSync(join(psDir, "powershell.exe")) && !parts.some((p) => p.toLowerCase() === psDir.toLowerCase())) {
    env[key] = [...parts, psDir].join(delimiter);
  }
}

const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve("electron-builder/package.json")), "cli.js");
const result = spawnSync(process.execPath, [cli, "--config", "electron-builder.config.cjs", "--win", "nsis", "portable", ...process.argv.slice(2)], {
  cwd: join(here, ".."),
  env,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
