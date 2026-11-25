import { createHash } from "node:crypto";
import { resolve } from "node:path";

export function privateFolderKey(folder: string): string {
  const path = resolve(folder);
  const key = process.platform === "win32" ? path.toLowerCase() : path;
  return `project.private-folder.${createHash("sha256").update(key).digest("hex")}`;
}
