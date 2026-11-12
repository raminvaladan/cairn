/**
 * Installs the packaged NSIS installer silently, per-user, into a temporary folder, from this (non-elevated)
 * process. An installer that needed administrator rights would raise a UAC prompt and never finish here.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { INSTALLED_EXE, INSTALLER, INSTALL_DIR, METRICS, PORTABLE } from "./paths.js";
import { dirBytes, recordMetric } from "./metrics.js";

function isElevated(): boolean {
  // `net session` succeeds only in an elevated process.
  return spawnSync("net", ["session"], { stdio: "ignore" }).status === 0;
}

export default function globalSetup(): void {
  if (!existsSync(INSTALLER)) throw new Error(`No installer at ${INSTALLER}. Run \`pnpm package\` first.`);
  rmSync(METRICS, { force: true });
  rmSync(INSTALL_DIR, { recursive: true, force: true });
  const elevated = isElevated();
  const started = Date.now();
  // NSIS: /S silent, /D=<dir> must be last and unquoted.
  const run = spawnSync(INSTALLER, ["/S", `/D=${INSTALL_DIR}`], { stdio: "inherit", timeout: 180_000, windowsVerbatimArguments: true });
  if (run.status !== 0) throw new Error(`Installer exited with ${run.status ?? run.signal ?? run.error?.message}`);
  const installMs = Date.now() - started;
  if (!existsSync(INSTALLED_EXE)) throw new Error(`Installer finished but ${INSTALLED_EXE} is missing.`);
  recordMetric("install", {
    elevatedProcess: elevated,
    installMs,
    installerBytes: statSync(INSTALLER).size,
    portableBytes: existsSync(PORTABLE) ? statSync(PORTABLE).size : null,
    installedBytes: dirBytes(INSTALL_DIR),
    installDir: INSTALL_DIR,
    installedResources: readdirSync(join(INSTALL_DIR, "resources")),
  });
  writeFileSync(`${INSTALL_DIR}.marker`, "installed by tests/e2e/global-setup.ts\n");
}
