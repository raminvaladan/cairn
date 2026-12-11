import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpForkUpdates } from "./upfork-updates.js";

const bytes = "real fixture bytes";
const artifact = {
  id: "345678ab-3456-4567-8567-abcdef000000",
  version: "0.1.10",
  fileName: "Cairn-Code-Setup-0.1.10-x64.exe",
  sizeBytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};

let cache: string;
beforeEach(async () => { cache = await mkdtemp(join(tmpdir(), "cairn-update-test-")); });
afterEach(async () => { await rm(cache, { recursive: true, force: true }); });

function start(fetch: (url: string, options: RequestInit) => Promise<Response>, version = "0.1.9") {
  const showFile = vi.fn();
  const markAsDownloaded = vi.fn(async () => {});
  const changed = vi.fn();
  const updates = new UpForkUpdates({
    cache, version, arch: "x64", kind: "setup", enabled: true, fetch, showFile, markAsDownloaded, changed,
    log: { warn: vi.fn() },
  });
  return { updates, showFile, markAsDownloaded, changed };
}

describe("UpFork Windows updates", () => {
  it("checks the numerical version, resumes interrupted bytes, and reveals only after the user asks", async () => {
    const file = join(cache, artifact.id, artifact.fileName);
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith("/x64/setup")) return Response.json(artifact);
      expect(url).toBe(`https://upfork.dev/api/cairn/v1/update/file/${artifact.id}`);
      if (!options.headers) return new Response(bytes.slice(0, 6));
      expect(new Headers(options.headers).get("Range")).toBe("bytes=6-");
      return new Response(bytes.slice(6), {
        status: 206, headers: { "Content-Range": `bytes 6-${bytes.length - 1}/${bytes.length}` },
      });
    });
    const { updates, showFile, markAsDownloaded, changed } = start(fetch);
    const first = updates.check();
    expect(updates.check()).toBe(first);
    await first;
    expect(updates.status().state).toBe("error");
    expect(await readFile(`${file}.part`, "utf8")).toBe(bytes.slice(0, 6));
    await updates.check();
    expect(updates.status()).toMatchObject({ state: "ready", version: "0.1.10" });
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ state: "downloading" }));
    expect(await readFile(file, "utf8")).toBe(bytes);
    expect(markAsDownloaded).toHaveBeenCalledWith(`${file}.part`);
    expect(showFile).not.toHaveBeenCalled();
    expect(await updates.reveal()).toBe(true);
    expect(showFile).toHaveBeenCalledWith(file);
    await writeFile(file, Buffer.alloc(bytes.length, 1));
    expect(await updates.reveal()).toBe(false);
    expect(showFile).toHaveBeenCalledTimes(1);
  });

  it("rejects a checksum mismatch and skips an equal or older release", async () => {
    const fetch = vi.fn(async (url: string) => url.endsWith("/x64/setup") ? Response.json(artifact) : new Response("x".repeat(bytes.length)));
    const { updates, showFile } = start(fetch);
    await updates.check();
    expect(updates.status().state).toBe("error");
    expect(await updates.reveal()).toBe(false);
    expect(showFile).not.toHaveBeenCalled();
    fetch.mockClear();
    const { updates: current } = start(fetch, "0.1.11");
    await current.check();
    expect(current.status().state).toBe("current");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("treats a channel with no artifact as current (204)", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const { updates } = start(fetch);
    await updates.check();
    expect(updates.status().state).toBe("current");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("treats an equal published version as current", async () => {
    const fetch = vi.fn(async () => Response.json({ ...artifact, version: "0.1.10", fileName: artifact.fileName.replace(artifact.version, "0.1.10") }));
    const { updates } = start(fetch, "0.1.10");
    await updates.check();
    expect(updates.status().state).toBe("current");
  });
});
