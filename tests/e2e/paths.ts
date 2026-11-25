import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const RELEASE = join(ROOT, "apps/desktop/release/test");
const desktop = JSON.parse(readFileSync(join(ROOT, "apps/desktop/package.json"), "utf8")) as { version: string; productName: string };
const version = desktop.version;
/** The display name (D-P2b-01): window title, shortcuts, uninstall entry. */
export const DISPLAY_NAME = desktop.productName;
export const INSTALLER = join(RELEASE, `Cairn-Code-Setup-${version}-x64.exe`);
export const PORTABLE = join(RELEASE, `Cairn-Code-Portable-${version}-x64.exe`);
/** Installed by the global setup, per-user, into a temporary folder (never the real install location). */
export const INSTALL_DIR = join(tmpdir(), "cairn-e2e-install");
/** The exe keeps its name across the rename (D-P2b-02), so the uninstaller is still `Uninstall Cairn.exe`. */
export const INSTALLED_EXE = resolve(process.env["CAIRN_E2E_EXE"] ?? join(INSTALL_DIR, "Cairn.exe"));
/**
 * `CAIRN_E2E_EXE` points the tests at an unpacked build (`release/test/win-unpacked/Cairn.exe`) while a phase iterates;
 * the global setup then installs nothing. The proofs of record always run against the installed build (unset).
 */
export const USING_UNPACKED = process.env["CAIRN_E2E_EXE"] !== undefined;
export const UNINSTALLER = join(INSTALL_DIR, "Uninstall Cairn.exe");
/** Measurements the setup and tests write for PROGRESS. */
export const METRICS = join(ROOT, "test-results", "p1-metrics.json");
