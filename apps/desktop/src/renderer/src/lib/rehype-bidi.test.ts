import { describe, expect, it } from "vitest";
import { rehypeBidi, type HElement, type HNode, type HRoot } from "./rehype-bidi";

const t = (value: string): HNode => ({ type: "text", value });
const el = (tagName: string, children: HNode[], properties: Record<string, unknown> = {}): HElement => ({ type: "element", tagName, properties, children });
const run = (root: HRoot) => {
  rehypeBidi()(root);
  return root;
};
const html = (node: HNode): string => {
  if (node.type === "text") return (node as { value: string }).value;
  const e = node as HElement;
  const attrs = Object.entries(e.properties ?? {})
    .map(([k, v]) => ` ${k}="${String(v)}"`)
    .join("");
  return `<${e.tagName}${attrs}>${e.children.map(html).join("")}</${e.tagName}>`;
};

describe("rehypeBidi", () => {
  it("gives each paragraph its own direction", () => {
    const root = run({ type: "root", children: [el("p", [t("سلام دنیا")]), el("p", [t("Hello world")])] });
    expect(root.children.map((c) => (c as HElement).properties["dir"])).toEqual(["rtl", "ltr"]);
  });

  it("isolates Latin runs in a Persian paragraph, and leaves inline code ltr and untouched", () => {
    const root = run({ type: "root", children: [el("p", [t("برای C++ از "), el("code", [t("g++ -O2")]), t(" استفاده کنید.")])] });
    expect(html(root.children[0]!)).toBe('<p dir="rtl">برای <bdi dir="ltr">C++</bdi> از <code dir="ltr">g++ -O2</code> استفاده کنید.</p>');
  });

  it("decides a Persian paragraph that starts with an English word as rtl", () => {
    const root = run({ type: "root", children: [el("p", [t("TypeScript زبانی با نوع‌های ایستا است.")])] });
    expect((root.children[0] as HElement).properties["dir"]).toBe("rtl");
  });

  it("keeps code blocks ltr and never changes their letters", () => {
    const code = "const label = 'كتاب علي'; // Arabic letters kept as written";
    const root = run({ type: "root", children: [el("pre", [el("code", [t(code)])])] });
    expect(html(root.children[0]!)).toBe(`<pre dir="ltr"><code>${code}</code></pre>`);
  });

  it("shows Arabic ي and ك as Persian in prose", () => {
    const root = run({ type: "root", children: [el("p", [t("كتاب علي")])] });
    expect(html(root.children[0]!)).toBe('<p dir="rtl">کتاب علی</p>');
  });

  it("lets list items and table cells inherit the container's direction", () => {
    const list = el("ul", [el("li", [t("pnpm install")]), el("li", [t("نصب بسته")]), el("li", [t("اجرای تست‌ها")])]);
    const table = el("table", [el("tr", [el("td", [t("نام فایل")]), el("td", [t("value")])])]);
    const root = run({ type: "root", children: [list, table] });
    expect(list.properties["dir"]).toBe("rtl");
    expect(list.children.every((li) => (li as HElement).properties["dir"] === undefined)).toBe(true);
    expect(table.properties["dir"]).toBe("rtl");
    expect(html(root.children[1]!)).toBe('<table dir="rtl"><tr><td>نام فایل</td><td><bdi dir="ltr">value</bdi></td></tr></table>');
  });

  it("does not split text in left-to-right blocks", () => {
    const root = run({ type: "root", children: [el("p", [t("Run C++ builds with «سریع».")])] });
    expect(html(root.children[0]!)).toBe('<p dir="ltr">Run C++ builds with «سریع».</p>');
  });
});
