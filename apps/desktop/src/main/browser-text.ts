/**
 * The pure half of the browser pane (P10): what may load in it, how a page becomes text for the model, and how its
 * console and network logs are kept and written out. No Electron here, so all of it is unit-tested under plain Node.
 */

/** Addresses the pane loads in its main frame or a sub-frame: web pages only (B3). */
export function paneMayLoad(raw: string): boolean {
  if (raw === "about:blank") return true;
  try {
    const u = new URL(raw);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** What the person typed in the address bar, as an address: a bare host gets http:// (localhost) or https://. */
export function normalizeTyped(typed: string): string | undefined {
  const t = typed.trim();
  if (!t) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^(localhost|127\.0\.0\.1|\[::1\]):\d/i.test(t)) return paneMayLoad(t) && t !== "about:blank" ? t : undefined;
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/i.test(t);
  const candidate = `${local ? "http" : "https"}://${t}`;
  return paneMayLoad(candidate) ? candidate : undefined;
}

/** A short, safe name for a partition: the environment id with anything odd replaced. */
export function partitionFor(environmentId: string): string {
  return `persist:env-${environmentId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64)}`;
}

/** A file name a page proposed, made safe for a Windows folder: no path, no reserved characters or names. */
export function safeFileName(proposed: string): string {
  const base = proposed.replace(/\\/g, "/").split("/").pop() ?? "";
  // eslint-disable-next-line no-control-regex
  let name = base.replace(/[<>:"|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").trim();
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name)) name = `_${name}`;
  return (name || "download").slice(0, 200);
}

// ─── The page as a text tree ────────────────────────────────────────────────────────────────────────────────────

/** The part of a CDP `Accessibility.AXNode` this file reads. */
export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value?: { value?: unknown } }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}

/** Roles a model can act on; each gets a [number] it can pass to click or type. */
const ACTIONABLE = new Set([
  "link",
  "button",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
]);
/** Wrappers that add nothing as a line of their own: their children are written one level up. */
const TRANSPARENT = new Set(["generic", "none", "presentation", "group", "div", "section", "Section", "LayoutTable", "LayoutTableRow", "LayoutTableCell", "InlineTextBox", "LineBreak", "RootWebArea", "WebArea", "ignored"]);
/** Roles whose own name already says what their text children say. */
const NAMED_LEAF = new Set([...ACTIONABLE, "heading", "image", "img"]);

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const clean = (s: string): string => s.replace(/\s+/g, " ").trim();
const quote = (s: string): string => JSON.stringify(s.length > 160 ? `${s.slice(0, 157)}…` : s);

export interface PageText {
  text: string;
  /** [number] → the DOM node to act on (CDP backendNodeId). */
  refs: Map<number, number>;
  truncated: boolean;
}

/**
 * Writes the accessibility tree as indented lines a small model can read: headings, text, links, buttons and fields,
 * each actionable one with a [number]. Wrappers with nothing to say are folded away; text already said by a link's or a
 * button's name is not said twice. Capped at `maxChars`, with a line saying so.
 */
export function pageText(nodes: readonly AxNode[], maxChars = 24_000): PageText {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const root = nodes.find((n) => !n.parentId || !byId.has(n.parentId));
  const refs = new Map<number, number>();
  const lines: string[] = [];
  let size = 0;
  let truncated = false;
  const push = (depth: number, line: string): boolean => {
    if (truncated) return false;
    const l = `${"  ".repeat(Math.min(depth, 12))}${line}`;
    if (size + l.length + 1 > maxChars) {
      truncated = true;
      return false;
    }
    lines.push(l);
    size += l.length + 1;
    return true;
  };
  const visit = (node: AxNode, depth: number, seen: Set<string>): void => {
    if (truncated || seen.has(node.nodeId)) return;
    seen.add(node.nodeId);
    const role = str(node.role?.value);
    const name = clean(str(node.name?.value));
    const children = (node.childIds ?? []).map((id) => byId.get(id)).filter((n): n is AxNode => n !== undefined);
    if (node.ignored || TRANSPARENT.has(role) || (role === "paragraph" && !name) || (role === "list" && !name) || (role === "listitem" && !name)) {
      for (const c of children) visit(c, depth, seen);
      return;
    }
    if (role === "StaticText" || role === "text") {
      if (name) push(depth, quote(name).slice(1, -1));
      return;
    }
    const props = new Map((node.properties ?? []).map((p) => [p.name, p.value?.value]));
    const parts = [role];
    if (name) parts.push(quote(name));
    if (role === "heading" && props.get("level") !== undefined) parts.push(`level=${str(props.get("level"))}`);
    const value = clean(str(node.value?.value));
    if (value && role !== "link") parts.push(`value=${quote(value)}`);
    if (props.get("checked") !== undefined && str(props.get("checked")) !== "false") parts.push("checked");
    if (props.get("disabled") === true) parts.push("disabled");
    if (props.get("required") === true) parts.push("required");
    if (props.get("focused") === true) parts.push("focused");
    if (ACTIONABLE.has(role) && node.backendDOMNodeId !== undefined && props.get("disabled") !== true) {
      const ref = refs.size + 1;
      refs.set(ref, node.backendDOMNodeId);
      parts.push(`[${ref}]`);
    }
    push(depth, parts.join(" "));
    // A link's or a button's text is its name: its text children would only repeat it.
    if (NAMED_LEAF.has(role) && name) {
      for (const c of children) if (str(c.role?.value) !== "StaticText" && str(c.role?.value) !== "InlineTextBox") visit(c, depth + 1, seen);
      return;
    }
    for (const c of children) visit(c, depth + 1, seen);
  };
  if (root) visit(root, 0, new Set());
  if (truncated) lines.push(`[The page is longer; only its first ${maxChars} characters are shown.]`);
  return { text: lines.join("\n"), refs, truncated };
}

// ─── Console and network logs ───────────────────────────────────────────────────────────────────────────────────

export interface ConsoleEntry {
  level: "error" | "warning";
  text: string;
  source: string;
  at: number;
}

export interface RequestEntry {
  id: string;
  method: string;
  url: string;
  type: string;
  status?: number;
  failed?: string;
}

/** A bounded list that keeps the newest entries and counts what it dropped. */
export class Ring<T> {
  readonly #max: number;
  #items: T[] = [];
  #dropped = 0;
  constructor(max: number) {
    this.#max = max;
  }
  push(item: T): void {
    this.#items.push(item);
    if (this.#items.length > this.#max) {
      this.#items.shift();
      this.#dropped++;
    }
  }
  clear(): void {
    this.#items = [];
    this.#dropped = 0;
  }
  get items(): readonly T[] {
    return this.#items;
  }
  get dropped(): number {
    return this.#dropped;
  }
}

export function consoleText(entries: Ring<ConsoleEntry>, url: string): string {
  if (entries.items.length === 0) return `No errors or warnings in the console of ${url || "the page"} since it was loaded.`;
  const errors = entries.items.filter((e) => e.level === "error").length;
  const head = `${errors} error${errors === 1 ? "" : "s"} and ${entries.items.length - errors} warning${entries.items.length - errors === 1 ? "" : "s"} in the console of ${url || "the page"} since it was loaded${entries.dropped ? ` (${entries.dropped} older ones dropped)` : ""}:`;
  return [head, ...entries.items.map((e) => `- ${e.level}${e.source ? ` (${e.source})` : ""}: ${e.text.length > 2000 ? `${e.text.slice(0, 2000)}…` : e.text}`)].join("\n");
}

export function networkText(entries: Ring<RequestEntry>, url: string): string {
  if (entries.items.length === 0) return `No network requests from ${url || "the page"} since it was loaded.`;
  const failed = entries.items.filter((e) => e.failed !== undefined || (e.status ?? 0) >= 400).length;
  const head = `${entries.items.length} request${entries.items.length === 1 ? "" : "s"} from ${url || "the page"} since it was loaded, ${failed} failed${entries.dropped ? ` (${entries.dropped} older ones dropped)` : ""}:`;
  const line = (e: RequestEntry): string => {
    const result = e.failed !== undefined ? `failed: ${e.failed}` : e.status !== undefined ? String(e.status) : "pending";
    const u = e.url.length > 300 ? `${e.url.slice(0, 300)}…` : e.url;
    return `- ${e.method} ${u} → ${result}${e.type ? ` (${e.type.toLowerCase()})` : ""}`;
  };
  return [head, ...entries.items.map(line)].join("\n");
}
