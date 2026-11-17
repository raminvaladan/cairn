/**
 * Behaviour of the file tools, the shell detection and the `fetch_url` guards (unit level; the networked part of
 * `fetch_url` is in `fetch-url.net.test.ts`). Confinement, the backup/rewind path and the guards have their own proofs.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { globToRegExp, editFileTool, globTool, listDirTool, readFileTool } from "./fs-tools.js";
import { detectShell } from "./shell.js";
import { htmlToText, isPrivateAddress, fetchUrlTool } from "./fetch-url.js";
import { makeServices, toolCtx } from "./__test__/test-helpers.js";

let root: string;
let ctx: ReturnType<typeof toolCtx>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cairn-tb-"));
  ctx = toolCtx(makeServices([root]));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("read_file", () => {
  it("returns text with line numbers and honours a line range", async () => {
    writeFileSync(join(root, "f.txt"), "one\ntwo\nthree\nfour\n");
    const all = (await readFileTool.run({ path: join(root, "f.txt") }, ctx)) as { output: string };
    expect(all.output).toContain("1 | one");
    expect(all.output).toContain("4 | four");
    const part = (await readFileTool.run({ path: join(root, "f.txt"), startLine: 2, lineCount: 2 }, ctx)) as { output: string };
    expect(part.output).toContain("2 | two");
    expect(part.output).toContain("3 | three");
    expect(part.output).not.toContain("four");
  });

  it("reports a binary (non-UTF-8) file instead of showing bytes", async () => {
    writeFileSync(join(root, "b.bin"), Buffer.from([0xff, 0xfe, 0x00, 0x99, 0x80]));
    const out = (await readFileTool.run({ path: join(root, "b.bin") }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(true);
    expect(out.output).toContain("binary file");
  });

  it("a folder gives its entries, said to be a folder (L1, D-L1-05; it was refused before)", async () => {
    mkdirSync(join(root, "d"));
    const out = (await readFileTool.run({ path: join(root, "d") }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(true);
    expect(out.output).toContain("d is a folder, not a file");
  });
});

describe("list_dir and glob", () => {
  it("lists entries, folders first", async () => {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "a.txt"), "x");
    const out = (await listDirTool.run({}, ctx)) as { output: string };
    expect(out.output).toContain("src/");
    expect(out.output).toContain("a.txt");
    expect(out.output.indexOf("src/")).toBeLessThan(out.output.indexOf("a.txt"));
  });

  it("globs files and skips node_modules", async () => {
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "x");
    writeFileSync(join(root, "src", "b.ts"), "x");
    writeFileSync(join(root, "node_modules", "pkg", "c.ts"), "x");
    const out = (await globTool.run({ pattern: "**/*.ts" }, ctx)) as { output: string };
    expect(out.output).toContain("src/a.ts");
    expect(out.output).toContain("src/b.ts");
    expect(out.output).not.toContain("node_modules");
  });

  it("globToRegExp compiles ** and * correctly", () => {
    expect(globToRegExp("src/**/*.ts").test("src/a/b/c.ts")).toBe(true);
    expect(globToRegExp("src/**/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("*.ts").test("a.ts")).toBe(true);
    expect(globToRegExp("*.ts").test("a/b.ts")).toBe(false);
  });
});

describe("edit_file", () => {
  beforeEach(() => writeFileSync(join(root, "e.ts"), "const a = 1;\nconst a = 2;\nconst b = 3;\n"));

  it("fails loudly when the old text is not found", async () => {
    const out = (await editFileTool.run({ path: join(root, "e.ts"), old: "nowhere", new: "x" }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(false);
    expect(out.output).toContain("not found");
  });

  it("fails loudly on a non-unique match unless replaceAll", async () => {
    const out = (await editFileTool.run({ path: join(root, "e.ts"), old: "const a", new: "const z" }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(false);
    expect(out.output).toContain("not unique");
    const all = (await editFileTool.run({ path: join(root, "e.ts"), old: "const a", new: "const z", replaceAll: true }, ctx)) as { ok: boolean; output: string };
    expect(all.ok).toBe(true);
    expect(all.output).toContain("2 occurrences");
  });

  it("refuses to edit a non-UTF-8 file", async () => {
    writeFileSync(join(root, "bin.dat"), Buffer.from([0xff, 0x00, 0x99]));
    const out = (await editFileTool.run({ path: join(root, "bin.dat"), old: "a", new: "b" }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(false);
    expect(out.output).toContain("not valid UTF-8");
  });

  it("keeps a byte-order mark", async () => {
    writeFileSync(join(root, "bom.txt"), "\ufeffhello world\n", "utf8");
    const out = (await editFileTool.run({ path: join(root, "bom.txt"), old: "world", new: "there" }, ctx)) as { ok: boolean };
    expect(out.ok).toBe(true);
    const bytes = Buffer.from(await import("node:fs").then((fs) => fs.readFileSync(join(root, "bom.txt"))));
    expect(bytes[0]).toBe(0xef); // the UTF-8 BOM's first byte
    expect(bytes.toString("utf8")).toBe("\ufeffhello there\n");
  });
});

describe("shell detection", () => {
  it("picks PowerShell or cmd on Windows and names it", () => {
    const shell = detectShell({ SystemRoot: "C:\\Windows", ComSpec: "C:\\Windows\\System32\\cmd.exe" }, "win32");
    expect(["pwsh", "powershell", "cmd"]).toContain(shell.kind);
    expect(shell.name.length).toBeGreaterThan(0);
    expect(shell.commandArgs("echo hi").at(-1)).toContain("echo hi");
  });

  it("uses a POSIX shell elsewhere", () => {
    const shell = detectShell({ SHELL: "/bin/bash" }, "linux");
    expect(shell.kind).toBe("posix");
    expect(shell.commandArgs("ls")).toEqual(["-c", "ls"]);
  });
});

describe("fetch_url guards (unit)", () => {
  it("knows private, loopback and link-local addresses", () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.1", "169.254.1.1", "::1", "fe80::1", "fc00::1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it("refuses a non-http(s) scheme", async () => {
    const out = (await fetchUrlTool.run({ url: "ftp://example.com/x" }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(false);
    expect(out.output).toContain("http");
  });

  it("refuses localhost unless private addresses are allowed", async () => {
    const out = (await fetchUrlTool.run({ url: "http://localhost:9/x" }, ctx)) as { ok: boolean; output: string };
    expect(out.ok).toBe(false);
    expect(out.output).toContain("localhost");
  });

  it("reduces HTML to readable text", () => {
    const text = htmlToText("<html><head><style>b{}</style><script>evil()</script></head><body><h1>Title</h1><p>Hello <b>world</b></p></body></html>");
    expect(text).toContain("Title");
    expect(text).toContain("Hello");
    expect(text).not.toContain("evil");
    expect(text).not.toContain("<");
  });
});
