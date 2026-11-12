import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger, type Logger } from "@cairn/logging";
import { PROTOCOL_VERSION, type MainToCore } from "@cairn/protocol";
import { CoreSupervisor, type CoreChild } from "./core-supervisor.js";
import { handlePreloadRejection, handleRendererPing, isDevServer, isTrustedSender } from "./ipc.js";
import { legacyDataDir, resolveDataDir, type DataDirFs } from "./data-dir.js";
import { WINDOW_BACKGROUND, dimmed, scrimProgress, titleBarOverlay } from "./theme.js";

function memoryLogger(): Logger & { lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const log = createLogger({ name: "main", src: "main", echo: (l) => lines.push(JSON.parse(l) as Record<string, unknown>) });
  return Object.assign(log, { lines });
}

const info = (pid: number) => ({ version: "0.1.0", pid, runtime: "electron" as const, nodeVersion: "24.0.0" });

/** A stand-in for Electron's UtilityProcess that answers pings like the real core. */
class FakeCore extends EventEmitter implements CoreChild {
  constructor(readonly pid: number) {
    super();
  }
  received: MainToCore[] = [];
  postMessage(message: MainToCore): void {
    this.received.push(message);
    if (message.kind === "ping") {
      queueMicrotask(() => this.emit("message", { v: 1, kind: "pong", replyTo: message.id, sentAt: message.sentAt, core: info(this.pid) }));
    }
  }
  hello(): void {
    this.emit("message", { v: 1, kind: "hello", core: info(this.pid) });
  }
  crash(code = 1): void {
    this.emit("exit", code);
  }
  kill(): boolean {
    this.emit("exit", 0);
    return true;
  }
}

describe("core supervisor", () => {
  let children: FakeCore[];
  let log: ReturnType<typeof memoryLogger>;
  let sup: CoreSupervisor;

  beforeEach(() => {
    vi.useFakeTimers();
    children = [];
    log = memoryLogger();
    sup = new CoreSupervisor({
      fork: () => {
        const c = new FakeCore(1000 + children.length);
        children.push(c);
        return c;
      },
      log,
      baseBackoffMs: 100,
      maxBackoffMs: 1_000,
    });
    sup.start();
  });
  afterEach(() => {
    sup.stop();
    vi.useRealTimers();
  });

  it("is ready after the core's hello and pings it", async () => {
    expect(sup.getStatus().state).toBe("starting");
    children[0]?.hello();
    expect(sup.getStatus()).toMatchObject({ state: "ready", core: { pid: 1000 } });
    const result = await sup.ping();
    expect(result).toMatchObject({ ok: true, core: { pid: 1000 } });
  });

  it("restarts a dead core with doubling backoff, and the next ping reaches the new process", async () => {
    children[0]?.hello();
    children[0]?.crash();
    expect(sup.getStatus().state).toBe("restarting");
    expect(await sup.ping()).toMatchObject({ ok: false });
    await vi.advanceTimersByTimeAsync(99);
    expect(children).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(2);
    children[1]?.crash(); // crashes again before its hello: next delay doubles
    await vi.advanceTimersByTimeAsync(199);
    expect(children).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(3);
    children[2]?.hello();
    expect(sup.getStatus()).toMatchObject({ state: "ready", restarts: 2, core: { pid: 1002 } });
    expect(await sup.ping()).toMatchObject({ ok: true, core: { pid: 1002 } });
  });

  it("caps the backoff", async () => {
    for (let i = 0; i < 8; i++) {
      children.at(-1)?.crash();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(children).toHaveLength(9);
  });

  it("fails a ping in flight when the core dies, instead of hanging", async () => {
    children[0]?.hello();
    const child = children[0];
    if (!child) throw new Error("no child");
    child.postMessage = () => undefined; // never answers
    const pending = sup.ping();
    child.crash();
    expect(await pending).toMatchObject({ ok: false, error: "The core stopped before it answered." });
  });

  it("rejects and logs an invalid message from the core (core→main boundary)", () => {
    children[0]?.hello();
    log.lines.length = 0;
    for (const raw of [null, "pong", { v: 1, kind: "pong" }, { v: 9, kind: "hello", core: info(1) }, { v: 1, kind: "hello", core: { ...info(1), pid: -1 } }]) {
      sup.receive(raw);
    }
    expect(log.lines).toHaveLength(5);
    for (const line of log.lines) expect(line).toMatchObject({ level: "warn", msg: "rejected invalid message", data: { boundary: "core→main" } });
    expect(sup.getStatus()).toMatchObject({ core: { pid: 1000 } });
  });

  it("does not restart after stop()", async () => {
    sup.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(children).toHaveLength(1);
    expect(sup.getStatus().state).toBe("stopped");
  });
});

describe("renderer→main boundary", () => {
  it("rejects and logs an invalid request without reaching the core", async () => {
    const log = memoryLogger();
    const ping = vi.fn(async () => ({ v: PROTOCOL_VERSION, ok: true as const, coreRoundTripMs: 1, core: info(1) }));
    for (const raw of [undefined, 42, { v: 2 }, { v: 1, note: 5 }, { v: 1, extra: "x" }]) {
      expect(await handleRendererPing(raw, ping, log)).toMatchObject({ ok: false });
    }
    expect(ping).not.toHaveBeenCalled();
    expect(log.lines).toHaveLength(5);
    for (const line of log.lines) expect(line).toMatchObject({ msg: "rejected invalid message", data: { boundary: "renderer→main" } });
    expect(await handleRendererPing({ v: 1 }, ping, log)).toMatchObject({ ok: true });
  });

  it("logs what the preload rejected, and rejects a malformed report itself", () => {
    const log = memoryLogger();
    handlePreloadRejection({ boundary: "renderer→preload", issues: "v: invalid_value" }, log);
    handlePreloadRejection({ boundary: "anything", issues: "x" }, log);
    expect(log.lines.map((l) => (l["data"] as { boundary: string }).boundary)).toEqual(["renderer→preload", "preload→main"]);
  });

  it("trusts only the app's own origin and, in dev, the dev server", () => {
    expect(isTrustedSender("app://cairn/index.html", undefined)).toBe(true);
    expect(isTrustedSender("app://evil/index.html", undefined)).toBe(false);
    expect(isTrustedSender("https://example.com/", undefined)).toBe(false);
    expect(isTrustedSender("http://127.0.0.1:7310/", undefined)).toBe(false);
    expect(isTrustedSender("http://127.0.0.1:7310/", "http://127.0.0.1:7310")).toBe(true);
    expect(isTrustedSender(undefined, undefined)).toBe(false);
  });
});

describe("isDevServer", () => {
  it("lets the dev server's page and its hot-reload socket through, and nothing else", () => {
    const dev = "http://127.0.0.1:7310";
    expect(isDevServer("http://127.0.0.1:7310/src/main.tsx", dev)).toBe(true);
    expect(isDevServer("ws://127.0.0.1:7310/", dev)).toBe(true);
    expect(isDevServer("ws://127.0.0.1:7311/", dev)).toBe(false);
    expect(isDevServer("https://127.0.0.1:7310/", dev)).toBe(false);
    expect(isDevServer("http://example.com:7310/", dev)).toBe(false);
    expect(isDevServer("not a url", dev)).toBe(false);
  });
});

describe("data folder (D-P2b-02)", () => {
  const appData = String.raw`C:\Users\someone\AppData\Roaming`;
  const legacy = legacyDataDir(appData);
  const target = `${appData}\\Cairn`;
  function fakeFs(present: string[], renameError?: Error) {
    const dirs = new Set(present);
    const calls: string[] = [];
    const fs: DataDirFs = {
      exists: (p) => dirs.has(p),
      rename: (from, to) => {
        calls.push(`rename ${from} -> ${to}`);
        if (renameError) throw renameError;
        dirs.delete(from);
        dirs.add(to);
      },
      removeIfEmpty: (p) => calls.push(`removeIfEmpty ${p}`),
    };
    return { fs, calls };
  }

  it("uses an override as it is and moves nothing", () => {
    const { fs, calls } = fakeFs([legacy]);
    expect(resolveDataDir({ appData, override: "D:\\data", packaged: true }, fs)).toEqual({ dir: "D:\\data", event: "override" });
    expect(calls).toEqual([]);
  });

  it("starts fresh at %APPDATA%\\Cairn when nothing exists", () => {
    expect(resolveDataDir({ appData, packaged: true }, fakeFs([]).fs)).toEqual({ dir: target, event: "fresh" });
  });

  it("moves the folder an earlier build wrote (%APPDATA%\\@cairn\\desktop) instead of orphaning it", () => {
    const { fs, calls } = fakeFs([legacy]);
    expect(resolveDataDir({ appData, packaged: true }, fs)).toEqual({ dir: target, event: "moved", from: legacy });
    expect(calls).toEqual([`rename ${legacy} -> ${target}`, `removeIfEmpty ${appData}\\@cairn`]);
  });

  it("keeps using the old folder for this run when it is in use, and tries again next launch", () => {
    const { fs } = fakeFs([legacy], new Error("EPERM: operation not permitted"));
    expect(resolveDataDir({ appData, packaged: true }, fs)).toEqual({ dir: legacy, event: "move-failed", from: legacy, error: "EPERM: operation not permitted" });
  });

  it("uses the current folder and leaves an old one untouched when both exist", () => {
    const { fs, calls } = fakeFs([legacy, target]);
    expect(resolveDataDir({ appData, packaged: true }, fs)).toEqual({ dir: target, event: "both", from: legacy });
    expect(calls).toEqual([]);
  });

  it("gives a dev run its own folder and never touches the installed app's data", () => {
    const { fs, calls } = fakeFs([legacy]);
    expect(resolveDataDir({ appData, packaged: false }, fs)).toEqual({ dir: `${appData}\\Cairn-dev`, event: "fresh" });
    expect(calls).toEqual([]);
  });
});

describe("caption backdrop under a scrim (D-P2b-06)", () => {
  it("is the page background with no scrim, and the background under the page's scrim when it is fully up", () => {
    expect(titleBarOverlay(false).color).toBe(WINDOW_BACKGROUND.light);
    expect(titleBarOverlay(true).color).toBe(WINDOW_BACKGROUND.dark);
    // app.css: --scrim rgb(10 10 12 / 0.32) over #ffffff; rgb(0 0 0 / 0.55) over #0e0e0f.
    expect(dimmed("light", 1)).toBe("#b1b1b1");
    expect(dimmed("dark", 1)).toBe("#060607");
    expect(titleBarOverlay(false, 1).color).toBe("#b1b1b1");
  });

  it("fades with the page's curves and ends exactly at both ends", () => {
    expect(scrimProgress(0, true)).toBe(0);
    expect(scrimProgress(1, true)).toBe(1);
    expect(scrimProgress(0, false)).toBe(0);
    expect(scrimProgress(1, false)).toBe(1);
    // Ease-out in (most of the change early), ease-in out (most of it late).
    expect(scrimProgress(0.25, true)).toBeGreaterThan(0.7);
    expect(scrimProgress(0.25, false)).toBeLessThan(0.1);
    expect(scrimProgress(2, true)).toBe(1);
  });
});

describe("core supervisor: theme (P2b)", () => {
  it("asks the core for the stored choice and stores a new one", async () => {
    const log = memoryLogger();
    const core = new ThemeCore(7);
    const sup = new CoreSupervisor({ fork: () => core, log });
    sup.start();
    core.hello();
    await sup.whenReady(1000);
    expect(await sup.getTheme("C:\\data")).toBe("system");
    expect(await sup.setTheme("C:\\data", "dark")).toBe("dark");
    expect(await sup.getTheme("C:\\data")).toBe("dark");
    sup.stop();
  });

  it("whenReady rejects after its bound when the core never says hello", async () => {
    const sup = new CoreSupervisor({ fork: () => new ThemeCore(8), log: memoryLogger() });
    sup.start();
    await expect(sup.whenReady(30)).rejects.toThrow("not ready within 30 ms");
    sup.stop();
  });
});

/** A fake core that keeps a theme choice like the real one's settings service. */
class ThemeCore extends FakeCore {
  theme: "system" | "light" | "dark" = "system";
  override postMessage(message: MainToCore): void {
    super.postMessage(message);
    if (message.kind === "settings.theme.set") this.theme = message.theme;
    if (message.kind === "settings.theme.get" || message.kind === "settings.theme.set") {
      queueMicrotask(() => this.emit("message", { v: 1, kind: "settings.theme.result", replyTo: message.id, theme: this.theme }));
    }
  }
}
