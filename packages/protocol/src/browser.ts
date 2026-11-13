/**
 * The browser pane's messages (brief §5.9, P10). Schemas and types only.
 *
 *  - core → main `browser.call`: a model tool acts on the pane of one environment; main answers `browser.result`.
 *  - renderer ↔ main: the person's chrome (address bar, back, forward, reload, stop), where the pane sits on screen,
 *    its state, and the download question (B5).
 *
 * What a page says never travels here as an instruction: a reply is text for the model, marked as web content by the
 * tool (brief §5.8), and an image only for the person and the proof card.
 */
import { z } from "zod";

const v = z.literal(1);
const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const environmentId = z.string().min(1).max(64);

/** What a model tool asks the pane to do. `ref` numbers come from the last `read` of the page. */
export const BrowserRequest = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("open"), url: z.string().min(1).max(4096) }),
  z.strictObject({ op: z.literal("read") }),
  z.strictObject({ op: z.literal("click"), ref: z.number().int().positive().max(1_000_000) }),
  z.strictObject({ op: z.literal("type"), ref: z.number().int().positive().max(1_000_000), text: z.string().max(10_000), submit: z.boolean() }),
  z.strictObject({ op: z.literal("console") }),
  z.strictObject({ op: z.literal("network") }),
  z.strictObject({ op: z.literal("screenshot") }),
  /** The pane's current address, for the permission engine (Auto allows acting on a local page only). */
  z.strictObject({ op: z.literal("state") }),
]);
export type BrowserRequest = z.infer<typeof BrowserRequest>;

/** Main's answer to a tool. `png` is base64 (only `screenshot`); `url` is where the pane is after the call. */
export const BrowserReply = z.strictObject({
  ok: z.boolean(),
  text: z.string().max(400_000),
  url: z.string().max(4096).optional(),
  png: z.string().max(16_000_000).optional(),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
});
export type BrowserReply = z.infer<typeof BrowserReply>;

export const CoreBrowserCall = z.strictObject({ v, kind: z.literal("browser.call"), id, environmentId, sessionId: z.string().min(1).max(64), request: BrowserRequest });
export const CoreBrowserResult = z.strictObject({ v, kind: z.literal("browser.result"), replyTo: id, reply: BrowserReply });

// ─── renderer ↔ main ───────────────────────────────────────────────────────────────────────────────────────────

/** Where the page area is in the window, in CSS pixels of the app's page (main applies the zoom factor). */
export const PaneBounds = z.strictObject({
  x: z.number().min(0).max(100_000),
  y: z.number().min(0).max(100_000),
  width: z.number().min(0).max(100_000),
  height: z.number().min(0).max(100_000),
});
export type PaneBounds = z.infer<typeof PaneBounds>;

/** Show the environment's pane over the page area (creating it on first use), or hide every pane. */
export const BrowserShowRequest = z.strictObject({ v, environmentId, bounds: PaneBounds });
export const BrowserHideRequest = z.strictObject({ v });
export const BrowserNavRequest = z.strictObject({
  v,
  environmentId,
  action: z.enum(["go", "back", "forward", "reload", "stop"]),
  url: z.string().max(4096).optional(),
});
export const BrowserStateRequest = z.strictObject({ v, environmentId });
export const BrowserDownloadAnswer = z.strictObject({ v, id, save: z.boolean() });

/** What the chrome shows. `opened: false` means the pane was never opened in this run (it costs nothing yet). */
export const BrowserState = z.strictObject({
  v,
  environmentId,
  opened: z.boolean(),
  url: z.string().max(4096),
  title: z.string().max(1000),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  /** The last main-frame load failed: Chromium's code and words, and the address that failed. */
  failed: z.strictObject({ code: z.number().int(), description: z.string().max(500), url: z.string().max(4096) }).nullable(),
  /** One plain line about something the pane refused or changed (a new window, a blocked address). */
  notice: z.string().max(500).nullable(),
  /** Who acted last: the model's tools or the person. */
  actor: z.enum(["person", "model"]).nullable(),
});
export type BrowserState = z.infer<typeof BrowserState>;
export const BrowserStateReply = z.discriminatedUnion("ok", [
  z.strictObject({ v, ok: z.literal(true), state: BrowserState }),
  z.strictObject({ v, ok: z.literal(false), error: z.string().max(500) }),
]);
export type BrowserStateReply = z.infer<typeof BrowserStateReply>;

/** A page started a download: nothing is saved until the person answers (B5). */
export const BrowserDownloadAsk = z.strictObject({
  v,
  id,
  environmentId,
  filename: z.string().max(400),
  origin: z.string().max(400),
  bytes: z.number().int().nonnegative().nullable(),
});
export type BrowserDownloadAsk = z.infer<typeof BrowserDownloadAsk>;

/** Main → renderer: the model used the pane of this environment, so the Browser tab comes to the front. */
export const BrowserReveal = z.strictObject({ v, environmentId });
export type BrowserReveal = z.infer<typeof BrowserReveal>;
