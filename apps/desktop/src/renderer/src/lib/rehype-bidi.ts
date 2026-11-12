/**
 * A rehype pass that makes model and user text read right in Persian (brief §6.6), applied by ui/content.tsx after
 * markdown is parsed into HTML elements:
 *
 * - Each block (paragraph, heading, blockquote, list, table) gets `dir` from its own letters (lib/bidi.ts). Items and
 *   cells inherit their list's or table's direction, so a list never flips side halfway down.
 * - Code blocks are always `dir="ltr"`; inline code is `dir="ltr"` and isolated (CSS), so it never reorders the
 *   sentence around it.
 * - Inside right-to-left blocks, Latin runs ("C++", "Node 24.22", "Use system proxy") are wrapped in
 *   `<bdi dir="ltr">`, so their own punctuation stays with them.
 * - Arabic ي, ى and ك are shown as Persian ی and ک in prose text; code is never touched, so what is copied from a
 *   code block is exactly what was written.
 *
 * Works on a minimal hast shape (type/tagName/properties/children/value) so it needs no extra dependency.
 */
import { blockDirection, persianLetters, splitRuns, type Direction } from "./bidi";

export interface HText {
  type: "text";
  value: string;
  children?: undefined;
}
export interface HElement {
  type: "element";
  tagName: string;
  properties: Record<string, unknown>;
  children: HNode[];
}
export interface HRoot {
  type: "root";
  children: HNode[];
}
export type HNode = HText | HElement | { type: string; children?: HNode[]; value?: string };

const BLOCKS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "ol", "table"]);
/** Containers whose descendants inherit its direction instead of deciding their own. */
const INHERIT_INSIDE = new Set(["ul", "ol", "table"]);

function isElement(node: HNode): node is HElement {
  return node.type === "element";
}

/** The prose text of a node: everything but code, which does not decide a direction. */
export function proseText(node: HNode): string {
  if (node.type === "text") return (node as HText).value;
  if (isElement(node) && (node.tagName === "code" || node.tagName === "pre")) return " ";
  return (node.children ?? []).map(proseText).join("");
}

export function rehypeBidi() {
  return (tree: HRoot) => {
    visit(tree, "ltr", false);
  };
}

/**
 * Walks the tree. `dir` is the direction of the nearest block above; `inherited` is true inside a list or table.
 */
function visit(node: HNode, dir: Direction, inherited: boolean): void {
  const children = node.children;
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.type === "text") {
      const value = persianLetters((child as HText).value);
      if (dir === "rtl") {
        const pieces = runsAsNodes(value);
        children.splice(i, 1, ...pieces);
        i += pieces.length - 1;
      } else {
        (child as HText).value = value;
      }
      continue;
    }
    if (!isElement(child)) continue;
    if (child.tagName === "pre") {
      child.properties = { ...child.properties, dir: "ltr" };
      continue; // never touch code
    }
    if (child.tagName === "code") {
      child.properties = { ...child.properties, dir: "ltr" };
      continue;
    }
    if (child.tagName === "bdi") continue;
    let childDir = dir;
    let childInherited = inherited;
    if (BLOCKS.has(child.tagName) && !inherited) {
      childDir = blockDirection(proseText(child), dir);
      child.properties = { ...child.properties, dir: childDir };
      if (INHERIT_INSIDE.has(child.tagName)) childInherited = true;
    }
    visit(child, childDir, childInherited);
  }
}

function runsAsNodes(text: string): HNode[] {
  return splitRuns(text).map((run): HNode =>
    run.ltr ? { type: "element", tagName: "bdi", properties: { dir: "ltr" }, children: [{ type: "text", value: run.text }] } : { type: "text", value: run.text },
  );
}
