/**
 * Cloning one of the account's repositories into a new project folder (P19 follow-up, D-P19-09). git runs with no
 * shell; the token reaches it only through the GIT_CONFIG_* environment the caller gives (D-P12-05), so it is never on
 * a command line, in the remote URL, or in the clone's `.git/config`.
 */
import { execFile } from "node:child_process";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

export async function cloneInto(o: { url: string; parent: string; name: string; env: Readonly<Record<string, string>>; signal?: AbortSignal }): Promise<string> {
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(o.name) || o.name === "." || o.name === "..") throw new Error(`"${o.name.slice(0, 100)}" cannot be a folder name for the clone.`);
  const target = join(o.parent, o.name);
  let existed: boolean;
  try {
    existed = (await readdir(target)).length >= 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    existed = false;
  }
  if (existed && (await readdir(target)).length > 0) throw new Error(`${target} already exists and is not empty. Choose another place for the clone.`);
  if (!existed) await mkdir(target, { recursive: false });
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        "git",
        ["clone", "--quiet", "--", o.url, target],
        { env: { ...process.env, ...o.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" }, windowsHide: true, timeout: 15 * 60_000, maxBuffer: 4 * 1024 * 1024, ...(o.signal ? { signal: o.signal } : {}) },
        (error, _stdout, stderr) => {
          if (!error) return resolve();
          const why = String(stderr || error.message).replace(/AUTHORIZATION:[^\r\n]*/gi, "AUTHORIZATION: [hidden]").trim().slice(0, 600);
          reject(new Error(`git could not clone the repository: ${why}`));
        },
      );
    });
  } catch (error) {
    // Leave nothing half-made behind: remove the folder this call made (an existing empty one stays).
    if (!existed) await rm(target, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return target;
}
