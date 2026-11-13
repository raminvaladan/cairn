/** The pure half of the browser pane (P10): what loads, the page as text, the logs, the address bar, file names. */
import { describe, expect, it } from "vitest";
import { Ring, consoleText, networkText, normalizeTyped, pageText, paneMayLoad, partitionFor, safeFileName, type AxNode, type ConsoleEntry, type RequestEntry } from "./browser-text.js";

const n = (nodeId: string, role: string, name = "", childIds: string[] = [], extra: Partial<AxNode> = {}): AxNode => ({ nodeId, role: { value: role }, name: { value: name }, childIds, ...extra });

describe("what loads in the pane (B3)", () => {
  it("loads web pages only", () => {
    expect(paneMayLoad("http://localhost:7311/")).toBe(true);
    expect(paneMayLoad("https://example.test/")).toBe(true);
    expect(paneMayLoad("about:blank")).toBe(true);
    for (const bad of ["file:///C:/Windows/win.ini", "app://cairn/index.html", "chrome://gpu", "javascript:void 0", "data:text/html,x", "blob:http://x/1", "https://a:b@example.test/"]) expect(paneMayLoad(bad), bad).toBe(false);
  });

  it("gives each environment its own partition", () => {
    expect(partitionFor("01JABCDEF")).toBe("persist:env-01JABCDEF");
    expect(partitionFor("a/b:c")).toBe("persist:env-a_b_c");
  });

  it("reads what the person typed as an address", () => {
    expect(normalizeTyped("localhost:3000")).toBe("http://localhost:3000");
    expect(normalizeTyped("127.0.0.1:7311/x")).toBe("http://127.0.0.1:7311/x");
    expect(normalizeTyped("example.test")).toBe("https://example.test");
    expect(normalizeTyped("http://localhost:5173/")).toBe("http://localhost:5173/");
    expect(normalizeTyped("file:///C:/x.txt")).toBeUndefined();
    expect(normalizeTyped("javascript:alert(1)")).toBeUndefined();
    expect(normalizeTyped("  ")).toBeUndefined();
  });

  it("makes a proposed download name safe for a Windows folder", () => {
    expect(safeFileName("..\\..\\Windows\\evil.exe")).toBe("evil.exe");
    expect(safeFileName("re:port?.csv")).toBe("re_port_.csv");
    expect(safeFileName("CON.txt")).toBe("_CON.txt");
    expect(safeFileName("name. ")).toBe("name");
    expect(safeFileName("")).toBe("download");
  });
});

describe("the page as a text tree", () => {
  const tree: AxNode[] = [
    n("1", "RootWebArea", "Sample", ["2"]),
    n("2", "generic", "", ["3", "5", "7", "9", "11"], { parentId: "1" }),
    n("3", "heading", "Totals", ["4"], { parentId: "2", properties: [{ name: "level", value: { value: 1 } }] }),
    n("4", "StaticText", "Totals", [], { parentId: "3" }),
    n("5", "paragraph", "", ["6"], { parentId: "2" }),
    n("6", "StaticText", "Sum of   the  rows", [], { parentId: "5" }),
    n("7", "textbox", "Name", [], { parentId: "2", backendDOMNodeId: 70, value: { value: "Ada" } }),
    n("9", "button", "Save", ["10"], { parentId: "2", backendDOMNodeId: 90 }),
    n("10", "StaticText", "Save", [], { parentId: "9" }),
    n("11", "button", "Off", [], { parentId: "2", backendDOMNodeId: 110, properties: [{ name: "disabled", value: { value: true } }] }),
    n("12", "link", "Ignored", [], { parentId: "2", ignored: true, backendDOMNodeId: 120 }),
  ];

  it("writes headings, text and controls, numbers what can be acted on, and folds wrappers away", () => {
    const page = pageText(tree);
    expect(page.text).toBe(['heading "Totals" level=1', "Sum of the rows", 'textbox "Name" value="Ada" [1]', 'button "Save" [2]', 'button "Off" disabled'].join("\n"));
    expect([...page.refs]).toEqual([
      [1, 70],
      [2, 90],
    ]);
    expect(page.truncated).toBe(false);
  });

  it("caps a long page and says so", () => {
    const many: AxNode[] = [n("r", "RootWebArea", "", Array.from({ length: 500 }, (_, i) => `t${i}`)), ...Array.from({ length: 500 }, (_, i) => n(`t${i}`, "StaticText", `line number ${i} of a long page`, [], { parentId: "r" }))];
    const page = pageText(many, 2000);
    expect(page.truncated).toBe(true);
    expect(page.text.length).toBeLessThan(2200);
    expect(page.text.endsWith("only its first 2000 characters are shown.]")).toBe(true);
  });
});

describe("console and network logs", () => {
  it("keeps the newest entries and says what it dropped", () => {
    const ring = new Ring<ConsoleEntry>(2);
    for (const t of ["a", "b", "c"]) ring.push({ level: "error", text: t, source: "app.js:1", at: 0 });
    expect(ring.items.map((e) => e.text)).toEqual(["b", "c"]);
    expect(consoleText(ring, "http://localhost:7311/")).toBe("2 errors and 0 warnings in the console of http://localhost:7311/ since it was loaded (1 older ones dropped):\n- error (app.js:1): b\n- error (app.js:1): c");
    ring.clear();
    expect(consoleText(ring, "http://localhost:7311/")).toBe("No errors or warnings in the console of http://localhost:7311/ since it was loaded.");
  });

  it("lists requests with their result", () => {
    const ring = new Ring<RequestEntry>(10);
    ring.push({ id: "1", method: "GET", url: "http://localhost:7311/", type: "Document", status: 200 });
    ring.push({ id: "2", method: "GET", url: "http://localhost:7311/missing.js", type: "Script", status: 404 });
    ring.push({ id: "3", method: "POST", url: "http://localhost:7311/api", type: "Fetch", failed: "net::ERR_CONNECTION_REFUSED" });
    expect(networkText(ring, "http://localhost:7311/")).toBe(
      [
        "3 requests from http://localhost:7311/ since it was loaded, 2 failed:",
        "- GET http://localhost:7311/ → 200 (document)",
        "- GET http://localhost:7311/missing.js → 404 (script)",
        "- POST http://localhost:7311/api → failed: net::ERR_CONNECTION_REFUSED (fetch)",
      ].join("\n"),
    );
  });
});
