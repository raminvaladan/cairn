/**
 * Two small local proxies for tests of the network settings (brief §7.2): an HTTP proxy that tunnels with CONNECT,
 * and a SOCKS5 proxy (RFC 1928, no authentication, CONNECT only). Each records the targets it was asked for, so a test
 * proves the request really went through it. They can also refuse a tunnel, to test that failure's words.
 */
import { createServer, connect, type Server, type Socket } from "node:net";

export interface ProxyLog {
  /** `host:port` of each tunnel asked for, in order. */
  targets: string[];
}

abstract class TestProxy {
  protected server: Server | undefined;
  protected readonly sockets = new Set<Socket>();
  readonly log: ProxyLog = { targets: [] };
  /** When set, every tunnel is refused (HTTP 403 / SOCKS reply 2). */
  refuse = false;

  protected abstract onClient(client: Socket): void;

  async start(port: number, host = "127.0.0.1"): Promise<void> {
    const server = createServer((client) => {
      this.track(client);
      client.on("error", () => {});
      this.onClient(client);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve());
    });
    this.server = server;
  }

  protected track(s: Socket): void {
    this.sockets.add(s);
    s.on("close", () => this.sockets.delete(s));
  }

  protected pipe(client: Socket, host: string, port: number, onOpen: () => void, onFail: () => void): void {
    const upstream = connect({ host, port });
    this.track(upstream);
    upstream.on("error", () => {
      onFail();
      client.destroy();
    });
    upstream.on("connect", () => {
      onOpen();
      client.pipe(upstream);
      upstream.pipe(client);
    });
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((r) => server.close(() => r()));
  }
}

export class HttpConnectProxy extends TestProxy {
  protected onClient(client: Socket): void {
    let head = Buffer.alloc(0);
    const onData = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      client.off("data", onData);
      const line = head.subarray(0, head.indexOf("\r\n")).toString("latin1");
      const m = /^CONNECT \[?([^\]\s]+?)\]?:(\d+) HTTP\/1\.[01]$/.exec(line);
      if (!m?.[1] || !m[2]) {
        client.end("HTTP/1.1 405 Method Not Allowed\r\n\r\n");
        return;
      }
      this.log.targets.push(`${m[1]}:${m[2]}`);
      if (this.refuse) {
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const rest = head.subarray(end + 4);
      this.pipe(
        client,
        m[1],
        Number(m[2]),
        () => {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (rest.length > 0) client.unshift(rest);
        },
        () => client.end("HTTP/1.1 502 Bad Gateway\r\n\r\n"),
      );
    };
    client.on("data", onData);
  }
}

export class Socks5Proxy extends TestProxy {
  protected onClient(client: Socket): void {
    let buf = Buffer.alloc(0);
    let stage: "greet" | "request" = "greet";
    const onData = (chunk: Buffer): void => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === "greet") {
        if (buf.length < 2 || buf.length < 2 + (buf[1] ?? 0)) return;
        if (buf[0] !== 5) return void client.destroy();
        buf = buf.subarray(2 + (buf[1] ?? 0));
        client.write(Buffer.from([5, 0]));
        stage = "request";
      }
      if (buf.length < 5) return;
      const atyp = buf[3];
      let host: string;
      let at: number;
      if (atyp === 3) {
        const len = buf[4] ?? 0;
        if (buf.length < 5 + len + 2) return;
        host = buf.subarray(5, 5 + len).toString("utf8");
        at = 5 + len;
      } else if (atyp === 1) {
        if (buf.length < 10) return;
        host = [...buf.subarray(4, 8)].join(".");
        at = 8;
      } else {
        client.end(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0]));
        return;
      }
      const port = ((buf[at] ?? 0) << 8) | (buf[at + 1] ?? 0);
      client.off("data", onData);
      const rest = buf.subarray(at + 2);
      this.log.targets.push(`${host}:${port}`);
      if (this.refuse) {
        client.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
        return;
      }
      this.pipe(
        client,
        host,
        port,
        () => {
          client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          if (rest.length > 0) client.unshift(rest);
        },
        () => client.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0])),
      );
    };
    client.on("data", onData);
  }
}
