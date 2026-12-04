/**
 * Folders outside the project, with the person's permission (P19 follow-up, D-P19-12): nothing outside is reachable
 * until the person allows that folder, the question comes in every mode (Bypass included) and is never stored as a
 * rule, and a credentials-looking file there is still asked about before it is read.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requestFolderAccessTool } from "./folder-access.js";
import { readFileTool } from "./fs-tools.js";
import { PermissionEngine } from "./permission.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

const MODES = ["manual", "accept_edits", "plan", "auto", "bypass"] as const;
let base: string;
let root: string;
let outside: string;
let logFile: string;
let key: string;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "cairn-access-"));
  root = join(base, "project");
  outside = join(base, "AppData", "Cairn", "logs");
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  logFile = join(outside, "core.log");
  writeFileSync(logFile, "worker stopped at step 50\n");
  mkdirSync(join(base, ".ssh"));
  key = join(base, ".ssh", "id_ed25519");
  writeFileSync(key, "-----BEGIN OPENSSH PRIVATE KEY-----\nPLACEHOLDER-not-a-key\n-----END OPENSSH PRIVATE KEY-----\n");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("folders outside the project", () => {
  it("a folder outside the project is reachable only after the person allows it, in every mode", async () => {
    const before = (await readFileTool.run({ path: logFile }, toolCtx(makeServices([root])))) as { ok: boolean; output: string };
    expect(before.ok).toBe(false);
    expect(before.output).toContain("request_folder_access");

    for (const mode of MODES) {
      const d = new PermissionEngine({ roots: [root] }).check({ callId: "c", tool: requestFolderAccessTool, input: { path: outside, reason: "Read Cairn's logs to find why a worker stopped." }, mode });
      expect("ask" in d, mode).toBe(true);
      if ("ask" in d) {
        expect(d.ask.remember, mode).toBe(false);
        expect(d.ask.risk, mode).toBe("high");
        expect(d.ask.detail).toContain("Read Cairn's logs");
      }
    }

    const granted: string[] = [];
    const services = makeServices([root], { grantFolder: (p: string) => void granted.push(p) });
    const r = (await requestFolderAccessTool.run({ path: outside, reason: "Read the logs." }, toolCtx(services))) as { ok: boolean; output: string };
    expect(r.ok).toBe(true);
    expect(granted).toEqual([realpathSync(outside)]);

    const after = (await readFileTool.run({ path: logFile }, toolCtx(makeServices([root, ...granted])))) as { ok: boolean; output: string };
    expect(after.ok).toBe(true);
    expect(after.output).toContain("worker stopped at step 50");

    const whole = (await requestFolderAccessTool.run({ path: parse(outside).root, reason: "Everything." }, toolCtx(services))) as { ok: boolean };
    expect(whole.ok).toBe(false);
    expect(granted).toHaveLength(1);
  });

  it("an SSH key in a granted folder is still asked about before it is read", () => {
    const engine = new PermissionEngine({ roots: [root, join(base, ".ssh")] });
    for (const mode of ["bypass", "auto", "accept_edits"] as const) {
      const d = engine.check({ callId: "c", tool: readFileTool, input: { path: key }, mode });
      expect("ask" in d, mode).toBe(true);
      if ("ask" in d) expect(d.ask.risk).toBe("high");
    }
  });

  it("read mode never falls back to the legacy edit grant and fails closed without an admitted callback", async () => {
    const legacy: string[] = [];
    const services = makeServices([root], { grantFolder: (p: string) => void legacy.push(p) });
    const r = (await requestFolderAccessTool.run({ path: outside, reason: "Inspect the requested logs.", mode: "read" }, toolCtx(services))) as { ok: boolean; output: string };
    expect(r.ok).toBe(false);
    expect(r.output).toContain("cannot grant read-only");
    expect(legacy).toEqual([]);
  });
});
