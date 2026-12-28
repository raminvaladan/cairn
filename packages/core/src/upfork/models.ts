import { HostedCatalog, type HostedCatalogView } from "@cairn/protocol";
import type { UpForkAuth } from "./auth.js";
import type { UpForkHttp } from "./http.js";

/** Account-specific, process-memory-only metadata. This service never creates a provider account or executes a model. */
export class UpForkModels {
  #epoch = 0;
  #cached: HostedCatalog | undefined;
  #confirmedAt = 0;
  #attemptedAt = 0;
  #status: HostedCatalogView["status"] = "unavailable";
  #pending: Promise<void> | undefined;

  constructor(private readonly o: { auth: Pick<UpForkAuth, "signedIn" | "accessToken" | "afterUnauthorized">; http: Pick<UpForkHttp, "request">; baseUrl: string; unsupported: () => boolean; now?: () => number }) {}

  reset(): void {
    this.#epoch++;
    this.#cached = undefined;
    this.#confirmedAt = 0;
    this.#attemptedAt = 0;
    this.#status = "unavailable";
    this.#pending = undefined;
  }

  #now(): number { return this.o.now?.() ?? performance.now(); }

  view(): HostedCatalogView {
    if (!this.o.auth.signedIn) return { status: "signed_out" };
    if (this.o.unsupported()) return { status: "unsupported" };
    if (this.#cached) {
      const validForMs = Math.floor(this.#cached.maxStaleSeconds * 1000 - (this.#now() - this.#confirmedAt));
      const expires = this.#cached.account?.cairn.endsAt;
      if (validForMs > 0 && (!expires || Date.parse(expires) > Date.now())) {
        const catalog = this.#status === "current" ? this.#cached : {
          ...this.#cached, account: undefined,
          models: this.#cached.models.map(m => ({ ...m, rate: undefined, allowance: undefined })),
        };
        return { status: this.#status, catalog, validForMs: expires ? Math.min(validForMs, Date.parse(expires) - Date.now()) : validForMs };
      }
    }
    return { status: this.#cached ? "stale" : this.#status };
  }

  async read(force = false): Promise<HostedCatalogView> {
    if (!this.o.auth.signedIn || this.o.unsupported()) { this.reset(); return this.view(); }
    if (this.#pending) await this.#pending;
    else if (force || this.#attemptedAt === 0 || this.#now() - this.#attemptedAt >= ((this.#status === "current" ? this.#cached?.refreshSeconds ?? 60 : 30) * 1000)) {
      const request = this.#refresh(this.#epoch);
      this.#pending = request;
      await request;
      if (this.#pending === request) this.#pending = undefined;
    }
    return this.view();
  }

  async #refresh(epoch: number): Promise<void> {
    this.#attemptedAt = this.#now();
    const active = () => epoch === this.#epoch && this.o.auth.signedIn && !this.o.unsupported();
    const clear = (status: HostedCatalogView["status"]) => { this.#cached = undefined; this.#status = status; };
    try {
      const token = await this.o.auth.accessToken();
      if (!active()) return;
      if (!token) { this.#status = "offline"; return; }
      const etag = this.#cached ? `"${this.#cached.version}"` : undefined;
      const res = await this.o.http.request(`${this.o.baseUrl}/api/cairn/v1/models?schemaVersion=1`, { headers: { authorization: `Bearer ${token}`, accept: "application/json", "x-cairn-details": "1", ...(etag ? { "if-none-match": etag } : {}) }, signal: AbortSignal.timeout(8000), firstByteMs: 8000 });
      const raw = await res.text();
      if (!active()) return;
      if (res.status === 401) {
        clear("unavailable");
        void this.o.auth.afterUnauthorized().catch(() => undefined);
        return;
      }
      if (res.status === 304 && this.#cached && res.headers["etag"] === etag) {
        this.#confirmedAt = this.#now(); this.#status = "current"; return;
      }
      if (res.status >= 500 || res.status === 429) { this.#status = "offline"; return; }
      if (res.status !== 200 || raw.length > 1_000_000) { clear(res.status === 404 || res.status === 409 || res.status === 304 ? "unsupported" : "unavailable"); return; }
      const parsed = HostedCatalog.safeParse(JSON.parse(raw));
      if (!parsed.success || res.headers["etag"] !== `"${parsed.data.version}"`) { clear("unsupported"); return; }
      this.#cached = parsed.data; this.#confirmedAt = this.#now(); this.#status = "current";
    } catch (error) {
      if (active()) {
        if (error instanceof SyntaxError) clear("unsupported");
        else this.#status = "offline";
      }
    }
  }
}
