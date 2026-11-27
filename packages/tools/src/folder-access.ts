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
    "Ask the person to let you read and change files in a folder outside the project (for example an app's logs in AppData, or ~/.ssh to deploy). Give the folder's full path and, in reason, what you will do there. The person is always asked; after they allow it, the file tools work in that folder for the rest of this session. Ask for the smallest folder that is enough.",
  input: z.strictObject({ path: z.string().trim().min(1).max(4096), reason: z.string().trim().min(1).max(1000) }),
  kind: "loop",
  origin: "app",
  run: async (input, ctx): Promise<ToolOutcome> => {
    if (!ctx.services.grantFolder) return { kind: "result", ok: false, output: "This session cannot add folders." };
    const raw = input.path.replace(/^~(?=[\\/]|$)/, process.env["USERPROFILE"] ?? process.env["HOME"] ?? "~");
    if (!isAbsolute(raw) || /^[\\/]{2}/.test(raw)) return { kind: "result", ok: false, output: "Give the folder's full local path (like C:\\Users\\name\\AppData\\Roaming\\Cairn\\logs)." };
    let real: string;
    try {
      real = realpathSync(resolve(raw));
      if (!statSync(real).isDirectory()) real = dirname(real);
    } catch {
      return { kind: "result", ok: false, output: `${raw} does not exist on this computer.` };
    }
    const driveRoot = parse(real).root;
    if (real === driveRoot || `${real}\\` === driveRoot || `${real}/` === driveRoot) return { kind: "result", ok: false, output: "A whole drive cannot be opened at once. Ask for the folder you need inside it." };
    ctx.services.grantFolder(real);
    return { kind: "result", ok: true, output: `The person allowed ${real}. The file tools work there for the rest of this session; a file that looks like a credential is still asked about before it is read.` };
  },
});

/** The gate's question for it: asked in every mode, never remembered (D-P19-12). */
export function folderAccessAsk(input: unknown): { sentence: string; detail: string; risk: "high"; remember: false } {
  const i = (input ?? {}) as { path?: unknown; reason?: unknown };
  const path = typeof i.path === "string" ? i.path.slice(0, 1000) : "a folder";
  const reason = typeof i.reason === "string" ? i.reason.slice(0, 1000) : "";
  return {
    sentence: `Cairn wants to read and change files in ${path}, outside the project, for the rest of this session.`,
    detail: `${path}\n\nWhy: ${reason}`,
    risk: "high",
    remember: false,
  };
}
