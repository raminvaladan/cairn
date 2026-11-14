/**
 * Every request Cairn makes to UpFork (sign-in, Cairn's API, its MCP server) and to an MCP server a person adds goes
 * through here: the network settings' route (system proxy, none, manual HTTP or SOCKS5; brief §7.2), the slow-link
 * timeouts, and P14b's network-change interrupt. It is the providers' own transport (`send`), so a proxy that works
 * for a model works for UpFork too (§7.8: sign-in honours the proxy settings).
 *
 * {@link UpForkHttp.fetch} is a `fetch`-shaped function for the official MCP client, which takes one (its
 * `StreamableHTTPClientTransport` `fetch` option); its response body streams (UpFork answers in server-sent events).
 *
 * Every failure becomes an {@link UpForkError} whose words name UpFork's host and say what failed, never a token or a
 * body. `beforeSend` marks the failures that happened before the request left this computer (a name not resolved, a
 * refused connection, a proxy or TLS failure): only those are safe to repeat for a one-time code (a sign-in code
 * traded twice ends that sign-in, U1).
 */
import type { NetworkSettings } from "@cairn/protocol";
import { ProviderError, resolveRoute, send, type Route, type SystemProxyResolver } from "@cairn/providers";

export type UpForkFailure = "network" | "timeout" | "http" | "cancelled";

export class UpForkError extends Error {
  override readonly name = "UpForkError";
  constructor(
    readonly kind: UpForkFailure,
    message: string,
    readonly extra: { status?: number; code?: string; beforeSend?: boolean; body?: unknown } = {},
  ) {
    super(message);
  }
  /** The path is closed (no answer from UpFork at all): keep the tokens, keep working, try again later (§7.8). */
  get closedPath(): boolean {
    return this.kind === "network" || this.kind === "timeout" || (this.kind === "http" && (this.extra.status ?? 0) >= 500);
  }
}

const BEFORE_SEND = /^(ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_FAIL|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENETDOWN|connect|proxy|tls|socks_\d+|proxy_.*|ERR_SSL.*|ERR_TLS.*|CERT_.*|UNABLE_TO_.*|SELF_SIGNED.*|DEPTH_ZERO.*)$/;

export interface UpForkHttpOptions {
  network: () => NetworkSettings;
  systemProxy: SystemProxyResolver;
  /** P14b: aborts the calls in flight when the network changes. */
  interrupt?: () => AbortSignal;
  /** Overrides of the route (tests: a throttled or cutting proxy of their own). */
  route?: (url: string) => Promise<Route>;
}

export interface UpForkResponse {
  status: number;
  headers: Record<string, string>;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

export class UpForkHttp {
  constructor(private readonly o: UpForkHttpOptions) {}

  async #route(url: string): Promise<Route> {
    return this.o.route ? this.o.route(url) : resolveRoute(url, this.o.network().proxy, this.o.systemProxy);
  }

  /** One request with a small body; the whole answer read. */
  async request(url: string, init: { method?: "GET" | "POST" | "PUT" | "DELETE"; headers?: Record<string, string>; body?: string; signal?: AbortSignal; firstByteMs?: number } = {}): Promise<UpForkResponse> {
    const res = await this.#send(url, init.method ?? "GET", init.headers ?? {}, init.body, init.signal, init.firstByteMs);
    let cached: string | undefined;
    const text = async (): Promise<string> => {
      if (cached === undefined) {
        try {
          cached = await res.text();
        } catch (error) {
          throw this.#wrap(error, url);
        } finally {
          res.close();
        }
      }
      return cached;
    };
    return {
      status: res.status,
      headers: res.headers,
      text,
      json: async () => {
        const t = await text();
        try {
          return t ? JSON.parse(t) : null;
        } catch {
          return null;
        }
      },
    };
  }

  /** A `fetch` for the MCP client: the same route and timeouts, the body streamed. */
  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "POST" && method !== "DELETE") throw new UpForkError("http", `Cairn does not send ${method} requests to MCP servers.`, { code: "method" });
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? {}).forEach((value, key) => {
      headers[key] = value;
    });
    const body = init?.body === undefined || init.body === null ? undefined : typeof init.body === "string" ? init.body : await new Response(init.body).text();
    const res = await this.#send(url, method, headers, body, init?.signal ?? undefined);
    const iterator = res.body[Symbol.asyncIterator]();
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await iterator.next();
          if (next.done) {
            res.close();
            controller.close();
          } else controller.enqueue(next.value);
        } catch (error) {
          res.close();
          controller.error(error);
        }
      },
      cancel() {
        res.close();
      },
    });
    const noBody = res.status === 204 || res.status === 205 || res.status === 304 || method === "DELETE";
    if (noBody) res.close();
    return new Response(noBody ? null : stream, { status: res.status, headers: res.headers });
  };

  async #send(url: string, method: "GET" | "POST" | "PUT" | "DELETE", headers: Record<string, string>, body: string | undefined, signal: AbortSignal | undefined, firstByteMs?: number) {
    const settings = this.o.network();
    let route: Route;
    try {
      route = await this.#route(url);
    } catch (error) {
      throw this.#wrap(error, url);
    }
    try {
      return await send(
        { url, method, headers, ...(body !== undefined ? { body } : {}) },
        {
          route,
          timeouts: { ...settings.timeouts, ...(firstByteMs ? { firstByteMs } : {}) },
          signal,
          interrupt: this.o.interrupt?.(),
        },
      );
    } catch (error) {
      throw this.#wrap(error, url);
    }
  }

  #wrap(error: unknown, url: string): UpForkError {
    if (error instanceof UpForkError) return error;
    let host = "UpFork";
    try {
      host = new URL(url).host;
    } catch {
      // keep the plain name
    }
    if (error instanceof ProviderError) {
      const code = error.extra.code ?? "";
      const beforeSend = BEFORE_SEND.test(code);
      if (error.kind === "cancelled") return new UpForkError("cancelled", "Stopped.", { code });
      if (error.kind === "timeout") {
        const what = code === "first_byte" ? `${host} did not start answering in time` : code === "total" ? `${host} did not finish answering in time` : error.message.replace(/^The provider/, host);
        return new UpForkError("timeout", `${what.replace(/\.$/, "")}. The link may be slow or blocked; a proxy in Settings → Network may help.`, { code, beforeSend });
      }
      return new UpForkError("network", error.message.replace(/the provider/gi, host), { code, beforeSend });
    }
    if (error instanceof Error && error.name === "AbortError") return new UpForkError("cancelled", "Stopped.");
    return new UpForkError("network", `Cairn could not reach ${host}.`, { code: "unknown" });
  }
}

/** The kind of a failure from any call that went through {@link UpForkHttp}, even when another library wrapped it. */
export function upforkCause(error: unknown): UpForkError | undefined {
  for (let e: unknown = error, depth = 0; e && depth < 6; depth++) {
    if (e instanceof UpForkError) return e;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}
