/**
 * A local stand-in for GitHub (P12): the OAuth device flow and the pull-request and check-run endpoints Cairn calls,
 * answering in the shapes of GitHub's documentation (read 2026-11-13; see `packages/core/src/git/github.ts`). No real
 * GitHub account, token or network call is ever used: tokens are made-up placeholder strings, and a pull request's
 * head commit is read from a local bare repository the test names, so "pushed" means pushed to that folder.
 *
 * Web paths (`/login/...`) and API paths (under `/api`) share one port: Cairn is started with
 * `CAIRN_GITHUB_WEB_URL=http://127.0.0.1:<port>` and `CAIRN_GITHUB_API_URL=http://127.0.0.1:<port>/api`.
 *
 * Every request is recorded (method, path, the Authorization header, the body) so a test can assert it received
 * exactly the expected calls, and that the token appeared nowhere but in that header.
 */
import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface Recorded {
  method: string;
  path: string;
  authorization: string | undefined;
  body: string;
  /** Every header but Authorization, joined, for the "token only in the header" check. */
  otherHeaders: string;
}

export interface StandinOptions {
  clientId: string;
  token: string;
  login: string;
  /** owner/repo → the local bare repository its branches are read from. */
  repos: Record<string, string>;
  /** How many polls answer `authorization_pending` before the token (default 1). */
  pendingPolls?: number;
  /** The interval the device code asks for, in seconds (GitHub's default is 5; tests use 1). */
  interval?: number;
}

interface Pull {
  number: number;
  repo: string;
  title: string;
  body: string;
  head: string;
  base: string;
  state: "open" | "closed";
}

export class GitHubStandin {
  readonly requests: Recorded[] = [];
  readonly pulls: Pull[] = [];
  #server: Server | undefined;
  #port = 0;
  #polls = 0;
  readonly #o: StandinOptions;

  constructor(options: StandinOptions) {
    this.#o = options;
  }

  get webUrl(): string {
    return `http://127.0.0.1:${this.#port}`;
  }
  get apiUrl(): string {
    return `${this.webUrl}/api`;
  }
  /** The `user_code` the device flow shows. */
  readonly userCode = "WDJB-MJHT";

  /** The calls a test cares about: method and path, in order (polls collapsed to one line each). */
  calls(): string[] {
    return this.requests.map((r) => `${r.method} ${r.path.replace(/\?.*$/, (q) => q)}`);
  }

  start(port: number): Promise<void> {
    this.#port = port;
    return new Promise((resolve, reject) => {
      const s = createServer((req, res) => void this.#handle(req, res));
      s.once("error", reject);
      s.listen(port, "127.0.0.1", () => {
        this.#server = s;
        resolve();
      });
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.#server) return resolve();
      this.#server.closeAllConnections();
      this.#server.close(() => resolve());
      this.#server = undefined;
    });
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const path = req.url ?? "/";
    const headers = { ...req.headers };
    const authorization = typeof headers.authorization === "string" ? headers.authorization : undefined;
    delete headers.authorization;
    this.requests.push({ method: req.method ?? "GET", path, authorization, body, otherHeaders: JSON.stringify(headers) });
    const send = (status: number, json: unknown): void => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(json));
    };
    const url = new URL(path, this.webUrl);

    // ── Device flow (web host) ──
    if (req.method === "POST" && url.pathname === "/login/device/code") {
      const form = new URLSearchParams(body);
      if (form.get("client_id") !== this.#o.clientId) return send(200, { error: "incorrect_client_credentials" });
      return send(200, { device_code: "3584d83530557fdd1f46af8289938c8ef79f9dc5", user_code: this.userCode, verification_uri: `${this.webUrl}/login/device`, expires_in: 900, interval: this.#o.interval ?? 1 });
    }
    if (req.method === "POST" && url.pathname === "/login/oauth/access_token") {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:device_code") return send(200, { error: "unsupported_grant_type" });
      if (form.get("device_code") !== "3584d83530557fdd1f46af8289938c8ef79f9dc5") return send(200, { error: "incorrect_device_code" });
      if (this.#polls++ < (this.#o.pendingPolls ?? 1)) return send(200, { error: "authorization_pending" });
      return send(200, { access_token: this.#o.token, token_type: "bearer", scope: "repo" });
    }

    // ── API ──
    if (!url.pathname.startsWith("/api/")) return send(404, { message: "Not Found" });
    if (authorization !== `Bearer ${this.#o.token}`) return send(401, { message: "Bad credentials" });
    const p = url.pathname.slice(4);
    if (req.method === "GET" && p === "/user") return send(200, { login: this.#o.login, id: 1, type: "User" });
    const m = /^\/repos\/([^/]+\/[^/]+)\/(pulls(?:\/(\d+))?|commits\/([0-9a-f]+)\/check-runs)$/.exec(p);
    if (!m) return send(404, { message: "Not Found" });
    const repo = m[1]!;
    const bare = this.#o.repos[repo];
    if (!bare) return send(404, { message: "Not Found" });
    if (m[4]) return send(200, { total_count: 1, check_runs: [{ id: 1, name: "test", status: "completed", conclusion: "success" }] });
    const number = m[3] ? Number(m[3]) : undefined;
    if (number === undefined && req.method === "GET") {
      const head = url.searchParams.get("head") ?? "";
      const branch = head.includes(":") ? head.split(":")[1] : head;
      const state = url.searchParams.get("state") ?? "open";
      return send(200, this.pulls.filter((x) => x.repo === repo && (!branch || x.head === branch) && (state === "all" || x.state === state)).map((x) => this.#json(x, bare)));
    }
    if (number === undefined && req.method === "POST") {
      const input = JSON.parse(body || "{}") as { head?: string; base?: string; title?: string; body?: string };
      if (!input.head || !input.base || !input.title) return send(422, { message: "Validation Failed", errors: [{ message: "head, base and title are required" }] });
      if (!this.#sha(bare, input.head)) return send(422, { message: "Validation Failed", errors: [{ message: `No commits between ${input.base} and ${input.head}` }] });
      if (this.pulls.some((x) => x.repo === repo && x.head === input.head && x.state === "open")) return send(422, { message: "Validation Failed", errors: [{ message: `A pull request already exists for ${repo.split("/")[0]}:${input.head}.` }] });
      const pull: Pull = { number: this.pulls.length + 1, repo, title: input.title, body: input.body ?? "", head: input.head, base: input.base, state: "open" };
      this.pulls.push(pull);
      return send(201, this.#json(pull, bare));
    }
    const pull = this.pulls.find((x) => x.repo === repo && x.number === number);
    if (!pull) return send(404, { message: "Not Found" });
    if (req.method === "GET") return send(200, this.#json(pull, bare));
    if (req.method === "PATCH") {
      const input = JSON.parse(body || "{}") as { title?: string; body?: string; base?: string; state?: "open" | "closed" };
      if (input.title !== undefined) pull.title = input.title;
      if (input.body !== undefined) pull.body = input.body;
      if (input.base !== undefined) pull.base = input.base;
      if (input.state !== undefined) pull.state = input.state;
      return send(200, this.#json(pull, bare));
    }
    return send(404, { message: "Not Found" });
  }

  #sha(bare: string, branch: string): string | undefined {
    try {
      return execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: bare, encoding: "utf8", windowsHide: true }).trim() || undefined;
    } catch {
      return undefined;
    }
  }

  #json(x: Pull, bare: string): Record<string, unknown> {
    const [owner] = x.repo.split("/");
    return {
      number: x.number,
      html_url: `${this.webUrl}/${x.repo}/pull/${x.number}`,
      state: x.state,
      draft: false,
      merged: false,
      merged_at: null,
      title: x.title,
      body: x.body,
      head: { ref: x.head, sha: this.#sha(bare, x.head) ?? "", label: `${owner}:${x.head}` },
      base: { ref: x.base, sha: this.#sha(bare, x.base) ?? "" },
    };
  }
}
