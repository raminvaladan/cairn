// Runs electron-builder for the Windows installer and portable build (D-P1-09).
//
// electron-builder 26.18 lists dependencies by spawning `powershell.exe -EncodedCommand …` on Windows, found through
// PATH. Windows PowerShell lives in %SystemRoot%\System32\WindowsPowerShell\v1.0 on every Windows install, but that
// folder is not always on PATH (it is not on this build laptop), and then packaging fails with
// "spawn powershell.exe ENOENT" (docs/LESSONS.md P1.2). Add the standard folder when it is missing.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeChecksums, writeDistributionFiles } from "./distribution.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const env = { ...process.env };
const args = process.argv.slice(2);
env.CAIRN_PACKAGE_TEST_INSPECTOR = args.includes("--test-inspector") ? "on" : "off";
if (env.CAIRN_PACKAGE_TEST_INSPECTOR === "on" && env.CAIRN_SIGN === "on") {
  throw new Error("A package with the test inspector cannot be signed.");
}

if (process.platform === "win32") {
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const psDir = join(env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0");
  const parts = (env[key] ?? "").split(delimiter);
  if (existsSync(join(psDir, "powershell.exe")) && !parts.some((p) => p.toLowerCase() === psDir.toLowerCase())) {
    env[key] = [...parts, psDir].join(delimiter);
  }
}

const require = createRequire(import.meta.url);
const desktop = join(here, "..");
const versionOverride = args.find((arg) => arg.startsWith("--config.extraMetadata.version="));
const version = versionOverride?.split("=")[1] ?? JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")).version;
const rg = require(require.resolve("@vscode/ripgrep", { paths: [join(desktop, "..", "..", "packages", "tools")] }));
writeDistributionFiles({
  desktop,
  electronManifest: require.resolve("electron/package.json"),
  ripgrep: rg.rgPath,
  publisher: env.CAIRN_SIGN === "on" && env.CAIRN_UPDATE_FEED ? env.CAIRN_UPDATE_PUBLISHER?.trim() : null,
  version,
});
const cli = join(dirname(require.resolve("electron-builder/package.json")), "cli.js");
const result = spawnSync(process.execPath, [cli, "--config", "electron-builder.config.cjs", "--win", "nsis", "portable", "--publish", "never", ...args.filter((arg) => arg !== "--test-inspector")], {
  cwd: desktop,
  env,
  stdio: "inherit",
});
if (result.status !== 0) process.exit(result.status ?? 1);
const outputOverride = args.find((arg) => arg.startsWith("--config.directories.output="));
await writeChecksums(resolve(desktop, outputOverride?.split("=")[1] ?? "release"), version);
