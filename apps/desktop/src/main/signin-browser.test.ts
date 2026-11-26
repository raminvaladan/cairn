import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openUpForkSignIn } from "./signin-browser.js";

const { execFile, spawn, stat } = vi.hoisted(() => ({ execFile: vi.fn(), spawn: vi.fn(), stat: vi.fn() }));
vi.mock("node:child_process", () => ({ default: { execFile, spawn } }));
vi.mock("node:fs/promises", () => ({ stat }));

const url = "https://upfork.dev/oauth/authorize?client_id=cairn&state=synthetic%20state";
const env = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", SystemRoot: "C:\\Windows" };
const chrome = "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe";
const firefox = "C:\\Program Files\\Mozilla Firefox\\firefox.exe";
const openDefault = vi.fn<() => Promise<void>>();

function installed(...paths: string[]): void {
  stat.mockImplementation(async (path: string) => ({ isFile: () => paths.includes(path) }));
}

describe("UpFork sign-in browser", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    installed();
    openDefault.mockResolvedValue(undefined);
    execFile.mockImplementation((_command, _args, _options, callback) => callback(null, ""));
    spawn.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });
  });

  it("prefers Chrome even when Firefox is in an earlier installation root, with a single URL argument", async () => {
    installed(chrome, firefox);
    await openUpForkSignIn(url, openDefault, "win32", env);
    expect(spawn).toHaveBeenCalledExactlyOnceWith(chrome, [url], { shell: false, detached: true, stdio: "ignore" });
    expect(openDefault).not.toHaveBeenCalled();
  });

  it("uses an absolute registered Chrome path for a custom installation", async () => {
    const custom = "D:\\My Programs\\Chrome\\chrome.exe";
    installed(custom, firefox);
    execFile.mockImplementation((_command, args: string[], _options, callback) => {
      const value = args[1]?.endsWith("\\chrome.exe") && args[3] === "/reg:32" ? custom : "chrome.exe";
      callback(null, `\r\n    (Default)    REG_SZ    ${value}\r\n`);
    });
    await openUpForkSignIn(url, openDefault, "win32", env);
    expect(spawn).toHaveBeenCalledExactlyOnceWith(custom, [url], expect.any(Object));
    expect(stat).not.toHaveBeenCalledWith("chrome.exe");
    expect(openDefault).not.toHaveBeenCalled();
  });

  it("uses Firefox when Chrome is missing", async () => {
    installed(firefox);
    await openUpForkSignIn(url, openDefault, "win32", env);
    expect(spawn).toHaveBeenCalledExactlyOnceWith(firefox, [url], expect.any(Object));
    expect(openDefault).not.toHaveBeenCalled();
  });

  it("waits for Chrome to spawn and tries Firefox when Windows rejects the launch", async () => {
    installed(chrome, firefox);
    spawn.mockImplementationOnce(() => {
      const child = new EventEmitter();
      queueMicrotask(() => child.emit("error", new Error("Synthetic launch failure")));
      return child;
    });
    await openUpForkSignIn(url, openDefault, "win32", env);
    expect(spawn.mock.calls.map(([path]) => path)).toEqual([chrome, firefox]);
    expect(openDefault).not.toHaveBeenCalled();
  });

  it("delegates to the Windows default when neither browser is installed", async () => {
    await openUpForkSignIn(url, openDefault, "win32", env);
    expect(spawn).not.toHaveBeenCalled();
    expect(openDefault).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("delegates to the default if the only installed browser cannot start", async () => {
    installed(firefox);
    spawn.mockImplementation(() => { throw new Error("Synthetic launch failure"); });
    await openUpForkSignIn(url, openDefault, "win32", env);
    expect(openDefault).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("uses the OS default directly outside Windows", async () => {
    await openUpForkSignIn(url, openDefault, "linux", env);
    expect(stat).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(openDefault).toHaveBeenCalledExactlyOnceWith(url);
  });
});
