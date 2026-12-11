import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { UpdateStatus } from "@cairn/protocol";
import type { Logger } from "@cairn/logging";

const ORIGIN = "https://upfork.dev";
const API = `${ORIGIN}/api/cairn/v1/update`;
const VERSION = /^(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,9})\.(0|[1-9]\d{0,9})$/;
const UPDATE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const MAX_BYTES = 250 * 1024 * 1024;
export const CAIRN_PRODUCT_URL = `${ORIGIN}/products/cairn-code`;

interface Artifact { id: string; version: string; fileName: string; sizeBytes: number; sha256: string }
type Kind = "setup" | "portable";

function newer(version: string, current: string): boolean {
  if (!VERSION.test(current)) return false;
  const right = current.split(".").map(Number);
  const difference = version.split(".").map(Number).map((part, index) => part - right[index]!).find((part) => part !== 0);
  return (difference ?? 0) > 0;
}

function artifactOf(value: unknown, arch: string, kind: Kind): Artifact {
  if (typeof value !== "object" || value === null) throw new Error("Invalid update metadata");
  const { id, version, fileName, sizeBytes, sha256 } = value as Partial<Artifact>;
  const label = kind === "setup" ? "Setup" : "Portable";
  if (typeof id !== "string" || !UPDATE_ID.test(id) || typeof version !== "string" || !VERSION.test(version)
    || fileName !== `Cairn-Code-${label}-${version}-${arch}.exe`
    || typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_BYTES
    || typeof sha256 !== "string" || !SHA256.test(sha256)) throw new Error("Invalid update metadata");
  return { id, version, fileName, sizeBytes, sha256 };
}

async function regularFileSize(path: string): Promise<number> {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return 0;
  if (!stat.isFile()) throw new Error("The update cache is not a regular file");
  return stat.size;
}

async function verified(path: string, file: Artifact): Promise<boolean> {
  if (await regularFileSize(path) !== file.sizeBytes) return false;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex") === file.sha256;
}

interface Options {
  cache: string;
  version: string;
  arch: string;
  kind: Kind;
  enabled: boolean;
  fetch: (url: string, options: RequestInit) => Promise<Response>;
  markAsDownloaded: (path: string) => Promise<void>;
  showFile: (path: string) => void;
  changed: (status: UpdateStatus) => void;
  log: Pick<Logger, "warn">;
}

/** Stage a published file. Only the user's explicit action reveals the checked file in Explorer. */
export class UpForkUpdates {
  private current: UpdateStatus;
  private running: Promise<void> | undefined;
  private ready: { path: string; file: Artifact } | undefined;

  constructor(private readonly options: Options) {
    this.current = { currentVersion: options.version, state: options.enabled ? "idle" : "disabled" };
  }

  status(): UpdateStatus {
    return this.current;
  }

  check(): Promise<void> {
    if (!this.options.enabled) return Promise.resolve();
    this.running ??= this.refresh().finally(() => { this.running = undefined; });
    return this.running;
  }

  async reveal(): Promise<boolean> {
    const ready = this.ready;
    if (!ready || this.current.state !== "ready") return false;
    try {
      if (!await verified(ready.path, ready.file)) throw new Error("The cached installer changed");
      await this.options.markAsDownloaded(ready.path);
      if (this.ready !== ready || this.current.state !== "ready") return false;
      this.options.showFile(ready.path);
      return true;
    } catch (error) {
      this.fail(error, ready.file.version);
      return false;
    }
  }

  private set(status: Omit<UpdateStatus, "currentVersion">): void {
    this.current = { currentVersion: this.options.version, ...status };
    this.options.changed(this.current);
  }

  private fail(error: unknown, version?: string): void {
    this.ready = undefined;
    this.options.log.warn("UpFork update could not be prepared", { error });
    this.set({ state: "error", ...(version === undefined ? {} : { version }) });
  }

  private async refresh(): Promise<void> {
    const { arch, kind } = this.options;
    let file: Artifact | undefined;
    this.set({ state: "checking" });
    try {
      const response = await this.options.fetch(`${API}/${arch}/${kind}`, {
        redirect: "error", credentials: "omit", signal: AbortSignal.timeout(20_000),
      });
      if (response.status !== 204) {
        if (!response.ok) throw new Error(`Update check returned HTTP ${response.status}`);
        file = artifactOf(await response.json(), arch, kind);
      }
      if (!file || !newer(file.version, this.options.version)) {
        this.ready = undefined;
        this.set({ state: "current" });
        await this.prune();
        return;
      }
      const folder = join(this.options.cache, file.id);
      const path = join(folder, file.fileName);
      await mkdir(folder, { recursive: true });
      if (!await verified(path, file)) {
        const partial = `${path}.part`;
        await this.download(file, partial);
        if (!await verified(partial, file)) {
          await rm(partial, { force: true });
          throw new Error("The download does not match UpFork's checksum");
        }
        await this.options.markAsDownloaded(partial);
        await rename(partial, path);
      }
      this.ready = { path, file };
      this.set({ state: "ready", version: file.version });
      await this.prune(file.id);
    } catch (error) {
      this.fail(error, file?.version);
    }
  }

  private async download(file: Artifact, path: string): Promise<void> {
    let offset = await regularFileSize(path);
    if (offset === file.sizeBytes) return;
    if (offset > file.sizeBytes) {
      await rm(path);
      offset = 0;
    }
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), 60_000).unref();
    const progress = (bytes: number) => this.set({ state: "downloading", version: file.version, progress: Math.floor(bytes * 100 / file.sizeBytes) });
    progress(offset);
    try {
      const response = await this.options.fetch(`${API}/file/${file.id}`, {
        redirect: "error", credentials: "omit", signal: abort.signal,
        ...(offset > 0 ? { headers: { Range: `bytes=${offset}-` } } : {}),
      });
      if (response.status === 200) offset = 0;
      else if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${offset}-${file.sizeBytes - 1}/${file.sizeBytes}`)
        throw new Error(`Unexpected update file response (HTTP ${response.status})`);
      const reader = response.body?.getReader();
      if (!reader) throw new Error("The update response has no file");
      const dest = await open(path, offset ? "a" : "w");
      let lastPercent = -1;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          timeout.refresh();
          offset += value.byteLength;
          if (offset > file.sizeBytes) throw new Error("The update exceeds its declared size");
          await dest.writeFile(value);
          const percent = Math.floor(offset * 100 / file.sizeBytes);
          if (percent !== lastPercent) progress(offset);
          lastPercent = percent;
        }
      } finally {
        await dest.close();
      }
      if (offset !== file.sizeBytes) throw new Error("The update download was interrupted");
    } finally {
      clearTimeout(timeout);
      abort.abort();
    }
  }

  private async prune(keep?: string): Promise<void> {
    try {
      const entries = await readdir(this.options.cache, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && UPDATE_ID.test(entry.name) && entry.name !== keep)
          await rm(join(this.options.cache, entry.name), { recursive: true, force: true });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.options.log.warn("Could not tidy the update cache", { error });
    }
  }
}

/** Preserve Windows' normal downloaded-file handling when the app writes the file itself. */
export function markUpForkDownload(path: string): Promise<void> {
  return writeFile(`${path}:Zone.Identifier`, `[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=${CAIRN_PRODUCT_URL}\r\n`);
}
