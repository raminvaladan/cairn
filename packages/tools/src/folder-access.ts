/**
 * A folder outside the project, with the person's permission (P19 follow-up, D-P19-12). The file tools stay confined
 * to the session's folders (Guard 1); this tool asks the person for one more folder. The gate asks in every mode,
 * Bypass included, and never stores the answer as a rule; once allowed, the folder is one of the session's folders until
 * the session ends. A drive's root is refused: the person allows a folder, not a whole disk. Credentials-looking files
 * in an allowed folder are still asked about before they are read (§5.8).
 */
import { realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, parse, resolve } from "node:path";
import { z } from "zod";
import { defineTool, type ToolOutcome } from "./tool.js";

export const REQUEST_FOLDER_ACCESS = "request_folder_access";

export const requestFolderAccessTool = defineTool({
  name: REQUEST_FOLDER_ACCESS,
  description:
    "Ask the person for access to a folder outside the project (for example, a folder of app logs). Give its full path and reason. Omit mode or use edit for the existing read-and-change grant. Use mode read only for a folder the person explicitly requested Cairn to inspect; that grant permits reads only. Ask for the smallest useful folder.",
  input: z.strictObject({ path: z.string().trim().min(1).max(4096), reason: z.string().trim().min(1).max(1000), mode: z.enum(["edit", "read"]).optional() }),
  kind: "loop",
  origin: "app",
  run: async (input, ctx): Promise<ToolOutcome> => {
    const raw = input.path.replace(/^~(?=[\\/]|$)/, process.env["USERPROFILE"] ?? process.env["HOME"] ?? "~");
    if (!isAbsolute(raw) || /^[\\/]{2}/.test(raw)) return { kind: "result", ok: false, output: "Give the folder's full local path (like C:\\Users\\name\\AppData\\Roaming\\Cairn\\logs)." };
    let real: string;
    try {
      real = realpathSync(resolve(raw));
      if (input.mode !== "read" && !statSync(real).isDirectory()) real = dirname(real);
    } catch {
      return { kind: "result", ok: false, output: `${raw} does not exist on this computer.` };
    }
    const driveRoot = parse(real).root;
    if (real === driveRoot || `${real}\\` === driveRoot || `${real}/` === driveRoot) return { kind: "result", ok: false, output: "A whole drive cannot be opened at once. Ask for the folder you need inside it." };
    if (input.mode === "read") {
      if (!ctx.services.grantReadFolder) return { kind: "result", ok: false, output: "This session cannot grant read-only folder access." };
      const granted = ctx.services.grantReadFolder(real, "once");
      return { kind: "result", ok: granted, output: granted ? `Read-only access was allowed for ${real}. Credentials-looking files still require their separate approval.` : "Read-only folder access was not approved." };
    }
    if (!ctx.services.grantFolder) return { kind: "result", ok: false, output: "This session cannot add folders." };
    ctx.services.grantFolder(real);
    return { kind: "result", ok: true, output: `The person allowed ${real}. The file tools work there for the rest of this session; a file that looks like a credential is still asked about before it is read.` };
  },
});

/** The gate's question for it: asked in every mode, never remembered (D-P19-12). */
export function folderAccessAsk(input: unknown): { sentence: string; detail: string; risk: "high"; remember: false } {
  const i = (input ?? {}) as { path?: unknown; reason?: unknown; mode?: unknown };
  const path = typeof i.path === "string" ? i.path.slice(0, 1000) : "a folder";
  const reason = typeof i.reason === "string" ? i.reason.slice(0, 1000) : "";
  const readOnly = i.mode === "read";
  return {
    sentence: readOnly
      ? `Cairn wants read-only access to ${path}, a folder you explicitly requested it to inspect.`
      : `Cairn wants to read and change files in ${path}, outside the project, for the rest of this session.`,
    detail: `${path}\n\nWhy: ${reason}`,
    risk: "high",
    remember: false,
  };
}
