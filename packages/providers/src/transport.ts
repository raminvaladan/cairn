/**
 * The HTTP transport every provider call goes through (brief §4.5, §7.2, §7.3). Built on `node:net`, `node:tls` and
 * `node:http` rather than `fetch`, because it must:
 *  - go through a manual HTTP proxy (CONNECT tunnel) or a SOCKS5 proxy (names resolved by the proxy), or the system's,
 *    which Node's `fetch` cannot do without a dispatcher library, and SOCKS5 not at all (D-P4-03);
 *  - tell apart where a failure happened (name, connect, proxy, TLS, first byte, idle, total) so the connection test
 *    and the error mapping can say it in plain words;
 *  - detect a stalled stream by an idle timer between chunks, not only a total one;
 *  - stop at once on cancel: the socket is destroyed, every timer cleared, nothing left running.
 */
import { connect as netConnect, type LookupFunction, type Socket } from "node:net";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { request as httpRequest, type IncomingMessage } from "node:http";
import type { NetworkTimeouts } from "@cairn/protocol";
import { ProviderError } from "./errors.js";

/** How to reach the target: directly, through an HTTP proxy's CONNECT tunnel, or through a SOCKS5 proxy. */
export type Route = { kind: "direct" } | { kind: "http"; host: string; port: number } | { kind: "socks5"; host: string; port: number };

export interface HttpRequest {
  url: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** Secret-bearing (the key travels here). Never logged; never put in an error. */
  headers: Record<string, string>;
  body?: string;
}

export type Phase = "proxy" | "dns" | "connect" | "tls" | "http";

export interface SendOptions {
  route: Route;
  timeouts: NetworkTimeouts;
  signal?: AbortSignal | undefined;
  /** DNS lookup for a direct connection (injectable so tests can make a name fail). */
  lookup?: LookupFunction | undefined;
  /** Told when each phase completes, with its duration: the connection test's steps. */
  onPhase?: ((phase: Phase, ms: number) => void) | undefined;
  /** Extra certificate authority to trust (PEM), e.g. a corporate TLS proxy's or a test certificate. Verification stays on. */
  ca?: string | undefined;
  /**
   * P14b: aborts when the network changes (a VPN switched, the machine woke). The connection is dropped at once and the
   * call fails as a `network` failure with code `network_changed`, which the runner retries straight away.
   */
  interrupt?: AbortSignal | undefined;
}

/** The code of a call dropped because the network changed under it (P14b). */
export const NETWORK_CHANGED = "network_changed";

export interface HttpResponse {
  status: number;
  /** Lower-case names. */
  headers: Record<string, string>;
  /** The body as it arrives. Throws a {@link ProviderError} on a stall (idle), a cut connection or a cancel. */
  body: AsyncIterable<Uint8Array>;
  /** The whole body as text (for errors and small JSON answers). */
  text(): Promise<string>;
  /** Stops reading and releases the socket and every timer. Safe to call twice. */
  close(): void;
}

const TLS_CODES = /^(ERR_SSL|ERR_TLS|EPROTO|CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|ERR_OSSL)/;

/** Maps a socket-level error to the app's kinds, keeping only the error's code (never its text, which can echo data). */
export function networkError(error: unknown, where: { host: string; port: number; phase: Phase }): ProviderError {
  if (error instanceof ProviderError) return error;
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? (error instanceof Error && error.message === "aborted" ? "ECONNRESET" : "unknown");
  const at = `${where.host}:${where.port}`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EAI_NONAME" || code === "EAI_FAIL")
    return new ProviderError("network", `The name ${where.host} could not be resolved (DNS). Check the address, the internet connection or the proxy.`, { code });
  if (code === "ECONNREFUSED")
    return new ProviderError("network", `The connection to ${at} was refused: nothing is listening there, or a firewall blocks it.`, { code });
  if (TLS_CODES.test(code) || where.phase === "tls")
    return new ProviderError("network", `A secure (TLS) connection to ${where.host} could not be made. A proxy or a network filter may be in the way.`, { code });
  if (code === "ENETUNREACH" || code === "EHOSTUNREACH" || code === "ENETDOWN")
    return new ProviderError("network", `The network to ${at} is unreachable. Check the internet connection.`, { code });
  return new ProviderError("network", `The connection to ${where.host} was cut.`, { code });
}

/**
 * Tracks one call's lifetime: the total deadline and the caller's cancel. `fail` destroys whatever socket is open, so
 * every pending read or write rejects at once with the reason.
 */
class Lifeline {
  private readonly sockets = new Set<{ destroy(error?: Error): void }>();
  private readonly waiters = new Set<(error: ProviderError) => void>();
  private totalTimer: NodeJS.Timeout | undefined;
  private readonly onAbort = (): void => this.fail(new ProviderError("cancelled", "Stopped.", { code: "cancelled" }));
  failure: ProviderError | undefined;

  private readonly onInterrupt = (): void =>
    this.fail(new ProviderError("network", "The network changed (a VPN, a new Wi-Fi or the computer waking up), so Cairn dropped the old connection.", { code: NETWORK_CHANGED }));

  constructor(
    private readonly signal: AbortSignal | undefined,
    totalMs: number,
    private readonly interrupt?: AbortSignal,
  ) {
    if (signal?.aborted) this.failure = new ProviderError("cancelled", "Stopped.", { code: "cancelled" });
    signal?.addEventListener("abort", this.onAbort, { once: true });
    if (interrupt?.aborted && !this.failure) this.failure = new ProviderError("network", "The network changed, so Cairn dropped the old connection.", { code: NETWORK_CHANGED });
    interrupt?.addEventListener("abort", this.onInterrupt, { once: true });
    this.totalTimer = setTimeout(
      () => this.fail(new ProviderError("timeout", `The provider did not finish within ${Math.round(totalMs / 1000)} s.`, { code: "total" })),
      totalMs,
    );
  }

  track<T extends { destroy(error?: Error): void }>(socket: T): T {
    this.sockets.add(socket);
    if (this.failure) socket.destroy(this.failure);
    return socket;
  }

  fail(error: ProviderError): void {
    if (this.failure && this.failure !== error) return;
    this.failure = error;
    for (const s of this.sockets) s.destroy(error);
    for (const w of this.waiters) w(error);
    this.waiters.clear();
    this.release();
  }

  /** Races `promise` against this call's failure and an optional phase timer. */
  race<T>(promise: Promise<T>, timeout?: { ms: number; error: () => ProviderError }): Promise<T> {
    if (this.failure) {
      // The promise was created by the caller before this call (e.g. `iterator.next()` of a socket just destroyed):
      // it will reject too, so it must be handled here or it becomes an unhandled rejection (LESSONS P4.2).
      promise.catch(() => {});
      return Promise.reject(this.failure);
    }
    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const onFail = (error: ProviderError): void => {
        if (timer) clearTimeout(timer);
        reject(error);
      };
      this.waiters.add(onFail);
      if (timeout) timer = setTimeout(() => this.fail(timeout.error()), timeout.ms);
      promise.then(
        (value) => {
          if (timer) clearTimeout(timer);
          this.waiters.delete(onFail);
          resolve(value);
        },
        (error: unknown) => {
          if (timer) clearTimeout(timer);
          this.waiters.delete(onFail);
          reject(error);
        },
      );
    });
  }

  /** Clears the total timer and the abort listener; sockets are the caller's to end. */
  release(): void {
    if (this.totalTimer) clearTimeout(this.totalTimer);
    this.totalTimer = undefined;
    this.signal?.removeEventListener("abort", this.onAbort);
    this.interrupt?.removeEventListener("abort", this.onInterrupt);
  }

  destroyAll(): void {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    this.release();
  }
}

function once(socket: Socket, event: "connect" | "secureConnect"): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      socket.off(event, onOk);
      reject(error);
    };
    const onOk = (): void => {
      socket.off("error", onError);
      resolve();
    };
    socket.once(event, onOk);
    socket.once("error", onError);
  });
}

/**
 * Reads a proxy's reply from `socket` until `done(buffer)` returns a result. The socket is NOT paused afterwards: a
 * socket paused with `pause()` stays paused when Node's HTTP client later attaches its own `data` listener, so the
 * response would never be read (LESSONS P4.3). Nothing can be lost in the hand-over: the next reader attaches in the
 * same tick (TLS takes the handle at once; the HTTP client on `nextTick`), before any I/O callback, and a proxy sends
 * nothing more until the client speaks — bytes after the reply are refused as a protocol error.
 */
function readUntil<T>(socket: Socket, done: (buffer: Buffer) => { result: T; rest: Buffer } | undefined): Promise<T> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const cleanup = (): void => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 64 * 1024) {
        cleanup();
        reject(Object.assign(new Error("proxy reply too large"), { code: "EPROXY" }));
        return;
      }
      const out = done(buffer);
      if (out) {
        cleanup();
        if (out.rest.length > 0) reject(Object.assign(new Error("proxy sent data before the request"), { code: "EPROXY" }));
        else resolve(out.result);
      }
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const onClose = (): void => {
      cleanup();
      reject(Object.assign(new Error("proxy closed the connection"), { code: "EPROXY" }));
    };
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

async function httpConnectTunnel(socket: Socket, host: string, port: number, proxy: string): Promise<void> {
  const authority = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\nProxy-Connection: keep-alive\r\n\r\n`);
  const status = await readUntil(socket, (buffer) => {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return undefined;
    const line = buffer.subarray(0, buffer.indexOf("\r\n")).toString("latin1");
    return { result: Number(/^HTTP\/1\.[01] (\d{3})/.exec(line)?.[1] ?? 0), rest: buffer.subarray(end + 4) };
  });
  if (status !== 200) {
    throw new ProviderError("network", `The proxy at ${proxy} would not open a tunnel to ${host} (it answered ${status || "something unreadable"}).`, {
      code: `proxy_${status}`,
    });
  }
}

const SOCKS_REPLY: Record<number, string> = {
  1: "general failure",
  2: "connection not allowed by its rules",
  3: "network unreachable",
  4: "host unreachable",
  5: "connection refused",
  6: "TTL expired",
  7: "command not supported",
  8: "address type not supported",
};

/** RFC 1928, no authentication, CONNECT by domain name so the proxy resolves it (a local DNS may be filtered). */
async function socks5Tunnel(socket: Socket, host: string, port: number, proxy: string): Promise<void> {
  socket.write(Buffer.from([5, 1, 0]));
  const method = await readUntil(socket, (b) => (b.length >= 2 ? { result: b[1], rest: b.subarray(2) } : undefined));
  if (method !== 0) throw new ProviderError("network", `The SOCKS5 proxy at ${proxy} wants a login, which Cairn does not support yet.`, { code: "socks_auth" });
  const name = Buffer.from(host, "utf8");
  if (name.length > 255) throw new ProviderError("bad_request", "The provider's host name is too long for SOCKS5.", { code: "socks_name" });
  socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 0xff])]));
  const reply = await readUntil(socket, (b) => {
    if (b.length < 5) return undefined;
    const atyp = b[3];
    const len = atyp === 1 ? 10 : atyp === 4 ? 22 : atyp === 3 ? 7 + (b[4] ?? 0) : 0;
    if (len === 0) return { result: 255, rest: Buffer.alloc(0) };
    return b.length >= len ? { result: b[1] ?? 255, rest: b.subarray(len) } : undefined;
  });
  if (reply !== 0) {
    throw new ProviderError("network", `The SOCKS5 proxy at ${proxy} could not reach ${host}: ${SOCKS_REPLY[reply] ?? "unknown reply"}.`, {
      code: `socks_${reply}`,
    });
  }
}

/** Sends one request and resolves when the response headers arrive. The body streams afterwards. */
export async function send(req: HttpRequest, opts: SendOptions): Promise<HttpResponse> {
  const url = new URL(req.url);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ProviderError("bad_request", "The base address must start with http:// or https://.", { code: "scheme" });
  const secure = url.protocol === "https:";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = url.port ? Number(url.port) : secure ? 443 : 80;
  const t = opts.timeouts;
  const life = new Lifeline(opts.signal, t.totalMs, opts.interrupt);
  const where = { host, port, phase: "connect" as Phase };
  const mark = (phase: Phase, since: number): void => opts.onPhase?.(phase, performance.now() - since);
  const timeoutError = (what: string, code: string, ms: number) => () =>
    new ProviderError("timeout", `${what} within ${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s.`, { code });

  try {
    // 1. A TCP connection, to the target or to the proxy.
    const viaProxy = opts.route.kind !== "direct";
    const dialHost = opts.route.kind === "direct" ? host : opts.route.host;
    const dialPort = opts.route.kind === "direct" ? port : opts.route.port;
    const proxyName = `${dialHost}:${dialPort}`;
    let started = performance.now();
    const raw = life.track(
      netConnect({ host: dialHost, port: dialPort, ...(opts.lookup && !viaProxy ? { lookup: opts.lookup } : {}), noDelay: true }),
    );
    raw.on("error", () => {}); // errors surface through the phase promises; an unhandled one would crash the core
    try {
      await life.race(once(raw, "connect"), {
        ms: t.connectMs,
        error: timeoutError(viaProxy ? `The proxy at ${proxyName} did not accept a connection` : `${host} did not accept a connection`, "connect", t.connectMs),
      });
    } catch (error) {
      if (viaProxy && !(error instanceof ProviderError)) {
        const code = (error as NodeJS.ErrnoException).code ?? "unknown";
        throw new ProviderError("network", `The proxy at ${proxyName} could not be reached (${code === "ECONNREFUSED" ? "connection refused" : code}). Check the proxy setting.`, {
          code: `proxy_${code}`,
        });
      }
      throw error;
    }
    mark(viaProxy ? "proxy" : "connect", started);

    // 2. Through the proxy to the target.
    if (opts.route.kind !== "direct") {
      started = performance.now();
      where.phase = "proxy";
      const tunnel = opts.route.kind === "http" ? httpConnectTunnel(raw, host, port, proxyName) : socks5Tunnel(raw, host, port, proxyName);
      await life.race(tunnel, { ms: t.connectMs, error: timeoutError(`The proxy at ${proxyName} did not open a tunnel`, "proxy", t.connectMs) });
      mark("connect", started);
    }

    // 3. TLS over whatever socket we have.
    let socket: Socket | TLSSocket = raw;
    if (secure) {
      started = performance.now();
      where.phase = "tls";
      const servername = /^[\d.]+$|:/.test(host) ? undefined : host;
      const secured = life.track(
        // `host` is what the certificate is checked against; without it (and with no SNI name, as for an IP address)
        // Node checks against a default name and a valid certificate fails (LESSONS P4.4).
        tlsConnect({ socket: raw, host, ...(servername ? { servername } : {}), ALPNProtocols: ["http/1.1"], ...(opts.ca ? { ca: opts.ca } : {}) }),
      );
      secured.on("error", () => {});
      await life.race(once(secured, "secureConnect"), { ms: t.connectMs, error: timeoutError(`The secure connection to ${host} was not set up`, "tls", t.connectMs) });
      socket = secured;
      mark("tls", started);
    }

    // 4. The request, until the response's headers.
    started = performance.now();
    where.phase = "http";
    const body = req.body === undefined ? undefined : Buffer.from(req.body, "utf8");
    const sock = socket;
    const clientReq = life.track(
      httpRequest({
        host,
        port,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: {
          host: url.port ? `${url.hostname}:${url.port}` : url.hostname,
          ...req.headers,
          ...(body ? { "content-length": String(body.length) } : {}),
          connection: "close",
        },
        createConnection: () => sock,
      }),
    );
    clientReq.on("error", () => {});
    const response = new Promise<IncomingMessage>((resolve, reject) => {
      clientReq.once("response", resolve);
      clientReq.once("error", reject);
    });
    clientReq.end(body);
    const res = await life.race(response, {
      ms: t.firstByteMs,
      error: timeoutError(`The provider did not start answering`, "first_byte", t.firstByteMs),
    });
    mark("http", started);
    life.track(res);
    res.on("error", () => {});
    return wrapResponse(res, life, t.idleMs, where);
  } catch (error) {
    life.destroyAll();
    if (life.failure && !(error instanceof ProviderError)) throw life.failure;
    throw networkError(error, where);
  }
}

function wrapResponse(res: IncomingMessage, life: Lifeline, idleMs: number, where: { host: string; port: number; phase: Phase }): HttpResponse {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(res.headers)) {
    if (value !== undefined) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
  }
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    life.destroyAll();
  };

  async function* chunks(): AsyncGenerator<Uint8Array> {
    const iterator = res[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    try {
      for (;;) {
        let step: IteratorResult<Buffer>;
        try {
          step = await life.race(iterator.next(), {
            ms: idleMs,
            error: () => new ProviderError("timeout", `The provider's stream stalled for ${Math.round(idleMs / 1000)} s.`, { code: "idle" }),
          });
        } catch (error) {
          throw life.failure ?? networkError(error, where);
        }
        if (step.done) break;
        yield step.value;
      }
      // A response cut before its end (chunked encoding unfinished) is reported by Node as an error above; a clean
      // end is complete at the HTTP level. Whether the provider's stream itself finished is the adapter's to judge.
    } finally {
      close();
    }
  }

  return {
    status: res.statusCode ?? 0,
    headers,
    body: chunks(),
    async text() {
      const parts: Buffer[] = [];
      let size = 0;
      for await (const chunk of chunks()) {
        size += chunk.length;
        if (size <= 2 * 1024 * 1024) parts.push(Buffer.from(chunk));
      }
      return Buffer.concat(parts).toString("utf8");
    },
    close,
  };
}
