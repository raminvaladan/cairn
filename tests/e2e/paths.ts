import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const RELEASE = join(ROOT, "apps/desktop/release");
const version = (JSON.parse(readFileSync(join(ROOT, "apps/desktop/package.json"), "utf8")) as { version: string }).version;
export const INSTALLER = join(RELEASE, `Cairn-Setup-${version}-x64.exe`);
export const PORTABLE = join(RELEASE, `Cairn-Portable-${version}-x64.exe`);
/** Installed by the global setup, per-user, into a temporary folder (never the real install location). */
export const INSTALL_DIR = join(tmpdir(), "cairn-e2e-install");
export const INSTALLED_EXE = join(INSTALL_DIR, "Cairn.exe");
/** Measurements the setup and tests write for PROGRESS. */
export const METRICS = join(ROOT, "test-results", "p1-metrics.json");
