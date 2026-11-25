/**
 * Where the app keeps its data (D-P2b-02). Fixed to `%APPDATA%\Cairn` for the installed app, whatever the display
 * name is, so renaming the product never strands a person's data. Builds before P2b let Electron derive the folder
 * from the package name, which put it at `%APPDATA%\@cairn\desktop`; that folder is moved to the new place on the
 * first launch that finds it, never silently left behind.
 *
 * Pure: the filesystem arrives as a parameter, so every branch is unit-tested (main.test.ts).
 */
import { join } from "node:path";

export interface DataDirFs {
  exists(path: string): boolean;
  /** Moves a folder (same volume: an atomic rename). Throws if the folder is in use. */
  rename(from: string, to: string): void;
  /** Removes a folder only if it is empty; never throws. */
  removeIfEmpty(path: string): void;
}

export interface DataDirInput {
  /** Electron's `app.getPath("appData")` (`%APPDATA%` on Windows). */
  appData: string;
  /** `--cairn-data-dir=<dir>` (tests, portable use): used as it is, nothing is moved. */
  override?: string | undefined;
  /** Directory of the NSIS portable launcher, before it extracts the app into temporary storage. */
  portableDir?: string | undefined;
  /** An unpackaged (dev) run keeps its own folder, so a dev schema never meets the installed app's database. */
  packaged: boolean;
}

export type DataDirResult =
  | { dir: string; event: "override" | "fresh" | "current" }
  | { dir: string; event: "moved"; from: string }
  /** Both folders exist: the current one is used and the old one is left in place, untouched, and logged. */
  | { dir: string; event: "both"; from: string }
  /** The old folder could not be moved (in use by a running older build): used as it is for this run only. */
  | { dir: string; event: "move-failed"; from: string; error: string };

export const DATA_DIR_NAME = "Cairn";
export const DEV_DATA_DIR_NAME = "Cairn-dev";

export function legacyDataDir(appData: string): string {
  return join(appData, "@cairn", "desktop");
}

export function resolveDataDir(input: DataDirInput, fs: DataDirFs): DataDirResult {
  if (input.override) return { dir: input.override, event: "override" };
  if (input.packaged && input.portableDir) {
    const dir = join(input.portableDir, "Cairn Code Data");
    return { dir, event: fs.exists(dir) ? "current" : "fresh" };
  }
  const dir = join(input.appData, input.packaged ? DATA_DIR_NAME : DEV_DATA_DIR_NAME);
  if (!input.packaged) return { dir, event: fs.exists(dir) ? "current" : "fresh" };
  const legacy = legacyDataDir(input.appData);
  const hasLegacy = fs.exists(legacy);
  if (fs.exists(dir)) return hasLegacy ? { dir, event: "both", from: legacy } : { dir, event: "current" };
  if (!hasLegacy) return { dir, event: "fresh" };
  try {
    fs.rename(legacy, dir);
  } catch (error) {
    return { dir: legacy, event: "move-failed", from: legacy, error: error instanceof Error ? error.message : String(error) };
  }
  fs.removeIfEmpty(join(input.appData, "@cairn"));
  return { dir, event: "moved", from: legacy };
}
