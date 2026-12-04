/**
 * `grep` — content search with ripgrep (brief §5.4). ripgrep ships bundled: `@vscode/ripgrep` (MIT) carries a
 * platform binary as an optional dependency, so nothing is fetched at run time (D-P6). The binary is resolved once,
 * preferring an explicit override (`CAIRN_RG_PATH`, for pinning and tests), then the bundled binary, then a `rg` on
 * PATH. When none is found, `grep` says so plainly and names the cause — it never silently returns nothing.
 *
 * The search root is confined (Guard 1) and passed to ripgrep as an argument (never through a shell), so the pattern
 * and path cannot be read as shell syntax. Output and match counts are capped.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import { z } from "zod";
import { Confiner, underRoot } from "./confine.js";
import { defineTool, type ToolOutcome } from "./tool.js";

// Named, not `require`: when electron-vite bundles the core it injects its own top-level `const require`, and a second
// `require` declaration in the same bundled scope is a SyntaxError that stops the whole core from loading (LESSONS P6.6).
const requireHere = createRequire(import.meta.url);

/** The most matching lines `grep` returns, and the longest line it shows (longer lines are a minified-file signal). */
const MAX_LINES = 400;
const MAX_COLUMNS = 400;
const RG_TIMEOUT_MS = 20_000;

let cachedRg: string | null | undefined;

/** Resolve the ripgrep binary: an override, then the bundled binary, then PATH. `null` means none was found. */
export function resolveRg(env: NodeJS.ProcessEnv = process.env): string | null {
  if (cachedRg !== undefined) return cachedRg;
  cachedRg = findRg(env);
  return cachedRg;
}

/** Test seam: forget the cached path so a different environment can be exercised. */
export function resetRgCache(): void {
  cachedRg = undefined;
}

function findRg(env: NodeJS.ProcessEnv): string | null {
  const name = process.platform === "win32" ? "rg.exe" : "rg";
  const override = env["CAIRN_RG_PATH"];
  if (override && existsSync(override)) return override;
  // In the packaged app the binary is shipped as an extra resource (electron-builder.config.cjs); the node_modules
  // path below is inside the asar there and does not exist on disk. `process.resourcesPath` is an Electron runtime
  // value (no Electron import), undefined under the CLI/tests.
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resources) {
    const packaged = join(resources, "ripgrep", name);
    if (existsSync(packaged)) return packaged;
  }
  try {
    const { rgPath } = requireHere("@vscode/ripgrep") as { rgPath: string };
    if (rgPath && existsSync(rgPath)) return rgPath;
  } catch {
    /* not installed: fall through to PATH */
  }
  for (const dir of (env["PATH"] ?? env["Path"] ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export const grepTool = defineTool({
  name: "grep",
  description:
    "Search the text of files in the project for a regular expression, with ripgrep. Give the pattern; optionally a path to search under " +
    "and a glob like \"*.ts\" to limit which files. Returns matching lines with their file and line number. Respects .gitignore.",
  input: z.strictObject({
    pattern: z.string().min(1).max(1024),
    path: z.string().max(4096).optional().describe("The folder to search under, or one file to search; the project root if left out or empty."),
    glob: z.string().min(1).max(256).optional().describe("Only files matching this glob, e.g. \"*.ts\" or \"src/**\"."),
    ignoreCase: z.boolean().optional(),
  }),
  kind: "read",
  origin: "file",
  run(input, ctx) {
    const rg = resolveRg();
    if (rg === null) {
      return Promise.resolve({ kind: "result", ok: false, output: "Search is unavailable: ripgrep was not found (the bundled binary is missing and no 'rg' is on PATH). Reinstall Cairn, or set CAIRN_RG_PATH to a ripgrep binary." });
    }
    const c = new Confiner(ctx.services.roots, ctx.services.readRoots);
    const base = input.path?.trim() ? input.path : c.base;
    const s = c.stat(base);
    if (!s.ok) return Promise.resolve(s.missing ? { kind: "result", ok: false, output: s.reason } : { kind: "result", ok: false, output: s.reason, refusedGuard: "confinement" });

    const args = ["--line-number", "--with-filename", "--no-heading", "--color", "never", `--max-columns=${MAX_COLUMNS}`, "--max-columns-preview"];
    if (input.ignoreCase) args.push("--ignore-case");
    if (input.glob) args.push("--glob", input.glob);
    args.push("--regexp", input.pattern, "--", s.real);

    return new Promise<ToolOutcome>((resolve) => {
      // L1: a model often gives one file as the path; it is searched, from its folder (a file as `cwd` made the spawn
      // fail with ENOENT, which named rg.exe as missing).
      execFile(rg, args, { cwd: s.stats.isDirectory() ? s.real : dirname(s.real), timeout: RG_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, windowsHide: true, signal: ctx.signal }, (error, stdout, stderr) => {
        const err = error as (Error & { code?: number | string; killed?: boolean }) | null;
        // ripgrep exits 1 when there are simply no matches: that is a success with an empty result, not an error.
        if (err && err.code === 1 && stderr.trim() === "") {
          resolve({ kind: "result", ok: true, output: `No match for "${input.pattern}" under ${underRoot(s.real, c.roots) || "."}.` });
          return;
        }
        if (err && err.code !== 0 && err.code !== 1) {
          if (ctx.signal.aborted) {
            resolve({ kind: "result", ok: false, output: "Search was cancelled." });
            return;
          }
          resolve({ kind: "result", ok: false, output: `Search failed: ${stderr.trim() || err.message}` });
          return;
        }
        const relOut = stdout.split("\n").map((line) => line.replace(s.real, underRoot(s.real, c.roots) || ".")).join("\n");
        const lines = relOut.split("\n").filter((l) => l.length > 0);
        const shown = lines.slice(0, MAX_LINES);
        const extra = lines.length > MAX_LINES ? `\n[${lines.length - MAX_LINES} more matching lines; narrow the pattern or the path.]` : "";
        resolve({ kind: "result", ok: true, output: `${lines.length} matching line${lines.length === 1 ? "" : "s"}:\n${shown.join("\n")}${extra}` });
      });
    });
  },
});
