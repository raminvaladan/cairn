/**
 * The scripted fake provider (brief §11: tests cost nothing to run). A real local HTTP server that speaks both wire
 * formats — OpenAI-compatible (`/v1/chat/completions`, `/v1/models`) and Anthropic (`/v1/messages`, `/v1/models`) —
 * driven by a script ({@link FakeScript}). It is deterministic: the same script and the same requests give the same
 * bytes. Delivery controls make a link slow, stall it or cut it mid-stream, under the test's control.
 *
 * Ports for Cairn (BUILD-RULES): 7313 is the fake provider's; tests may use 7311–7313.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { Socket } from "node:net";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import type { ApiFormat } from "@cairn/protocol";
import { FakeScript, type FakeDelivery, type FakeScriptInput, type FakeTurn } from "./script.js";
import { renderReply, renderAuthError, renderModels, type WireResponse } from "./render.js";

export interface RecordedRequest {
  format: ApiFormat | "unknown";
  method: string;
  path: string;
  /** Whether the request carried an accepted key. The key itself is not recorded. */
  keyAccepted: boolean;
  /** The request body as text (it never holds the key: keys travel in headers). */
  body: string;
  /** Lower-case header names that were present (values are not kept). */
  headerNames: string[];
  /** Timestamps (performance.now) for measurements. */
  receivedAt: number;
  firstEventAt?: number;
  closedAt?: number;
  /** True when the client went away before the response finished (a cancel). */
  clientAborted: boolean;
}

export interface FakeProviderOptions {
  script: FakeScriptInput;
  /** Directory fixture paths in the script are relative to. */
  baseDir?: string;
}

export class FakeProvider {
  private server: Server | undefined;
  private script: FakeScript;
  private baseDir: string;
  private turn = 0;
  private chats = 0;
  private listings = 0;
  /** The previous chat body per format: what a provider's prompt cache would hold. */
  private readonly previous = new Map<string, string>();
  private readonly sockets = new Set<Socket>();
  /** Requests since the last {@link load}. */
  readonly requests: RecordedRequest[] = [];
  /** Every request since the server was made (never cleared). */
  readonly history: RecordedRequest[] = [];
  /**
   * P14b: the provider refuses this network. While true, every request (a chat, the model list, Cairn's keyless check)
   * gets the format's 403 "country, region, or territory not supported", as a provider that blocks an IP does.
   */
  blockedHere = false;
  #lastStart: { port: number; host: string; tls?: { key: string; cert: string } | undefined } | undefined;

  constructor(options: FakeProviderOptions) {
    this.script = FakeScript.parse(options.script);
    this.baseDir = options.baseDir ?? process.cwd();
  }

  /** Replaces the script and starts its turns from the first. */
  load(script: FakeScriptInput, baseDir?: string): void {
    this.script = FakeScript.parse(script);
    if (baseDir) this.baseDir = baseDir;
    this.turn = 0;
    this.chats = 0;
    this.listings = 0;
    this.previous.clear();
    this.requests.length = 0;
  }

  get port(): number {
    const address = this.server?.address();
    return typeof address === "object" && address ? address.port : 0;
  }

  private secure = false;

  /** Both formats are served under the same `/v1`. */
  get baseUrl(): string {
    return `${this.secure ? "https" : "http"}://127.0.0.1:${this.port}/v1`;
  }

  /** Listens on `port`; with `tls` (a PEM key and certificate) it speaks HTTPS, as a real provider does. */
  async start(port: number, host = "127.0.0.1", tls?: { key: string; cert: string }): Promise<void> {
    this.#lastStart = { port, host, tls };
    const handler = (req: IncomingMessage, res: ServerResponse): void => void this.handle(req, res);
    const server: Server = tls ? createTlsServer(tls, handler) : createServer(handler);
    this.secure = tls !== undefined;
    server.on(tls ? "secureConnection" : "connection", (socket: Socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.server = server;
  }

  /** Stops listening and cuts every open connection, so the port is free when this resolves. */
  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /**
   * P14b: the path to the provider closes: the server stops listening and every open connection is cut (a stream
   * mid-reply included), so a new connection is refused, as with no internet. {@link restore} opens it again.
   */
  async cut(): Promise<void> {
    await this.stop();
  }

  /** P14b: listens again where it last listened, with the same script and its turns where they were. */
  async restore(): Promise<void> {
    if (this.server || !this.#lastStart) return;
    const { port, host, tls } = this.#lastStart;
    await this.start(port, host, tls);
  }

  /** P14b: the keys the fake accepts from now on, without restarting the script (a key revoked, then entered again). */
  setKeys(keys: string[]): void {
    this.script = { ...this.script, acceptKeys: [...keys] };
  }

  get listening(): boolean {
    return this.server !== undefined;
  }

  private nextTurn(): FakeTurn {
    const turns = this.script.turns;
    if (this.turn < turns.length) return turns[this.turn++] as FakeTurn;
    const last = turns.at(-1);
    if (this.script.whenExhausted === "repeat_last" && last) return last;
    return { reply: { kind: "error", error: "server" } };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    const format: ApiFormat | "unknown" =
      path.endsWith("/chat/completions") ? "openai" : path.endsWith("/messages") ? "anthropic" : req.headers["anthropic-version"] ? "anthropic" : req.headers["authorization"] ? "openai" : "unknown";
    const key = format === "anthropic" ? str(req.headers["x-api-key"]) : str(req.headers["authorization"])?.replace(/^Bearer\s+/i, "");
    const keyAccepted = key !== undefined && (this.script.acceptKeys.length === 0 || this.script.acceptKeys.includes(key));
    const record: RecordedRequest = {
      format,
      method: req.method ?? "GET",
      path,
      keyAccepted,
      body,
      headerNames: Object.keys(req.headers).sort(),
      receivedAt: performance.now(),
      clientAborted: false,
    };
    this.requests.push(record);
    this.history.push(record);
    res.on("close", () => {
      record.closedAt = performance.now();
      if (!res.writableFinished) record.clientAborted = true;
    });

    if (this.blockedHere) return writeWhole(res, renderReply(format === "unknown" ? "openai" : format, { kind: "error", error: "region" }, false, 8, { requestNumber: 0, inputChars: 0, cachedChars: 0 }));
    if (format === "unknown") return writeWhole(res, { status: 404, headers: { "content-type": "application/json" }, body: '{"error":"not found"}' });
    if (!keyAccepted) return writeWhole(res, renderAuthError(format));
    if (req.method === "GET" && path.endsWith("/models")) {
      if (this.script.modelsDelayMs) await new Promise((r) => setTimeout(r, this.script.modelsDelayMs));
      if (res.destroyed) return;
      const failing = this.script.modelsFailFirst === undefined || ++this.listings <= this.script.modelsFailFirst;
      // L1: a listing cut half-way (a reset mid-body), for the first N listings when no error is named.
      if (this.script.modelsFailFirst !== undefined && failing && !this.script.modelsError) {
        res.writeHead(200, { "content-type": "application/json" });
        res.write('{"data":[{"id":');
        res.flushHeaders();
        setTimeout(() => res.destroy(), 20);
        return;
      }
      if (this.script.modelsError && failing) return writeWhole(res, renderReply(format, { kind: "error", error: this.script.modelsError }, false, 8, { requestNumber: 0, inputChars: 0, cachedChars: 0, dialect: this.script.dialect }));
      return writeWhole(res, renderModels(format, this.script.models, this.script.dialect));
    }
    if (req.method !== "POST") return writeWhole(res, { status: 405, headers: {}, body: "" });

    let parsed: unknown;
    try {
      parsed = JSON.parse(body) as unknown;
    } catch {
      parsed = {};
    }
    const request = parsed as { system?: unknown; instructions?: unknown; messages?: unknown };
    const messages = Array.isArray(request.messages) ? request.messages as Array<{ role?: unknown; content?: unknown }> : [];
    const systemMessages = messages.filter((message) => message.role === "system" || message.role === "developer");
    const system = JSON.stringify([request.system ?? "", request.instructions ?? "", ...systemMessages]);
    const sideReply = system.includes("Suggest one short, useful next message") ? this.script.followupSuggestion
      : system.includes("Give this task a concise useful session title") ? this.script.sessionTitleSuggestion : undefined;
    if (sideReply !== undefined) {
      const reply = { kind: "text" as const, text: sideReply };
      const wire = renderReply(format, reply, (parsed as { stream?: unknown }).stream === true, 96, { requestNumber: ++this.chats, inputChars: body.length, cachedChars: 0, dialect: this.script.dialect });
      return deliver(res, wire, {}, record);
    }
    const turn = this.nextTurn();
    const stream = (parsed as { stream?: unknown }).stream === true;
    const prev = this.previous.get(format) ?? "";
    this.previous.set(format, body);
    const ctx = { requestNumber: ++this.chats, inputChars: body.length, cachedChars: sharedPrefix(prev, body), dialect: this.script.dialect, ...(turn.cost !== undefined ? { cost: turn.cost } : {}) };
    const wire =
      turn.reply.kind === "fixture"
        ? loadFixture(isAbsolute(turn.reply.file) ? turn.reply.file : join(this.baseDir, turn.reply.file))
        : renderReply(format, turn.reply, stream, turn.chunkChars ?? 8, ctx);
    await deliver(res, wire, { ...wire.delivery, ...turn.delivery }, record);
  }
}

/** How many leading characters two texts share. */
export function sharedPrefix(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function str(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", () => resolve(""));
  });
}

function writeWhole(res: ServerResponse, wire: WireResponse): void {
  res.writeHead(wire.status, wire.headers);
  res.end(wire.body ?? "");
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Writes `text` at `bytesPerSecond`, in `slice`-byte pieces; stops early if the client went away. Each write is awaited
 * until Node has handed it to the socket: a `socket.destroy()` right after an unawaited `write()` throws the bytes
 * away, so a "drop after N events" would lose events it had already "sent" (LESSONS P4.1).
 */
function written(res: ServerResponse, bytes: Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    if (res.destroyed) return resolve();
    res.write(bytes, () => resolve());
  });
}

async function writeThrottled(res: ServerResponse, text: string, bytesPerSecond: number | undefined, slice: number): Promise<void> {
  const bytes = Buffer.from(text, "utf8");
  if (!bytesPerSecond) return written(res, bytes);
  for (let i = 0; i < bytes.length && !res.destroyed; i += slice) {
    await written(res, bytes.subarray(i, i + slice));
    await sleep((Math.min(slice, bytes.length - i) / bytesPerSecond) * 1000);
  }
}

async function deliver(res: ServerResponse, wire: WireResponse, d: FakeDelivery, record: RecordedRequest): Promise<void> {
  if (d.headersDelayMs) await sleep(d.headersDelayMs);
  if (res.destroyed) return;
  res.writeHead(wire.status, wire.headers);
  res.flushHeaders();
  const slice = d.sliceBytes ?? 64;
  if (!wire.events) {
    await writeThrottled(res, wire.body ?? "", d.bytesPerSecond, slice);
    res.end();
    return;
  }
  for (let i = 0; i < wire.events.length; i++) {
    if (res.destroyed) return;
    if (d.dropAfterEvents !== undefined && i === d.dropAfterEvents) {
      res.socket?.destroy();
      return;
    }
    if (d.endAfterEvents !== undefined && i === d.endAfterEvents) break;
    if (d.stall && i === d.stall.afterEvents) await sleep(d.stall.ms);
    else if (i > 0 && d.eventDelayMs) await sleep(d.eventDelayMs);
    if (res.destroyed) return;
    if (i === 0) record.firstEventAt = performance.now();
    await writeThrottled(res, `${wire.events[i]}\n\n`, d.bytesPerSecond, slice);
  }
  res.end();
}

/** A recorded fixture file: the response exactly as the provider's documentation shows it. */
export interface FixtureFile {
  provenance: string;
  docs: string[];
  readOn: string;
  status: number;
  headers: Record<string, string>;
  /** For a stream: each SSE event's lines without the blank line that ends it. */
  events?: string[];
  /** For a whole response: the JSON body. */
  body?: unknown;
  delivery?: FakeDelivery;
}

export function loadFixture(path: string): WireResponse {
  const f = JSON.parse(readFileSync(path, "utf8")) as FixtureFile;
  return {
    status: f.status,
    headers: f.headers,
    ...(f.events ? { events: f.events } : { body: typeof f.body === "string" ? f.body : JSON.stringify(f.body) }),
    ...(f.delivery ? { delivery: f.delivery } : {}),
  };
}

export const fixtureDir = (fromFile: string): string => dirname(fromFile);
