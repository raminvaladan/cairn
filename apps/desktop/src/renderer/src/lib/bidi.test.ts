import { describe, expect, it } from "vitest";
import { blockDirection, countLetters, persianLetters, splitRuns } from "./bidi";

describe("blockDirection", () => {
  it("is right-to-left for Persian that starts with an English word (dir=auto gets this wrong)", () => {
    expect(blockDirection("React یک کتابخانه برای ساختن رابط کاربری است.")).toBe("rtl");
  });
  it("is left-to-right for English with a Persian word in it", () => {
    expect(blockDirection("The word «سلام» means hello in Persian.")).toBe("ltr");
  });
  it("leaves inline code, URLs and paths out of the count", () => {
    const text = "فایل `apps/desktop/src/renderer/src/main.tsx` را در https://example.com/docs/getting-started ببینید";
    expect(countLetters(text).ltr).toBe(0);
    expect(blockDirection(text)).toBe("rtl");
  });
  it("does not count Persian digits or punctuation as letters", () => {
    expect(countLetters("۱۲۳، ۴۵۶؟").rtl).toBe(0);
    expect(blockDirection("۱۲۳٬۴۵۶")).toBe("ltr");
  });
  it("breaks a tie by the first strong letter", () => {
    expect(blockDirection("ab سل")).toBe("ltr");
    expect(blockDirection("سل ab")).toBe("rtl");
  });
  it("uses the fallback when there are no letters", () => {
    expect(blockDirection("— 42 —", "rtl")).toBe("rtl");
    expect(blockDirection("")).toBe("ltr");
  });
  it("treats Arabic and Hebrew as right-to-left too", () => {
    expect(blockDirection("مرحبا بالعالم")).toBe("rtl");
    expect(blockDirection("שלום עולם")).toBe("rtl");
  });
});

describe("persianLetters", () => {
  it("shows Arabic Yeh, Alef Maksura and Kaf as Persian Yeh and Keheh", () => {
    expect(persianLetters("كتاب علي")).toBe("کتاب علی");
    expect(persianLetters("مصطفى")).toBe("مصطفی");
  });
  it("leaves everything else alone, including Persian letters already right", () => {
    const text = "یک کتاب، 12 page و `code`";
    expect(persianLetters(text)).toBe(text);
  });
});

describe("splitRuns", () => {
  const ltrRuns = (text: string) => splitRuns(text).filter((r) => r.ltr).map((r) => r.text);

  it("isolates a Latin name with its symbols: C++ and C# keep their order", () => {
    expect(ltrRuns("زبان C++ سریع است و C# هم.")).toEqual(["C++", "C#"]);
  });
  it("keeps a product and its version together, and leaves the sentence's full stop outside", () => {
    expect(ltrRuns("با Node 24.22 اجرا می‌شود.")).toEqual(["Node 24.22"]);
    expect(ltrRuns("از Electron استفاده کنید.")).toEqual(["Electron"]);
  });
  it("keeps a run of several English words as one run", () => {
    expect(ltrRuns("گزینهٔ Use system proxy را روشن کنید")).toEqual(["Use system proxy"]);
  });
  it("keeps a number that a Latin word follows on the Latin side: 1 min 12 s stays in order", () => {
    expect(ltrRuns("زمان: 1 min 12 s برای صف")).toEqual(["1 min 12 s"]);
    expect(ltrRuns("3 files تغییر کرد")).toEqual(["3 files"]);
  });
  it("does not isolate bare digits: Persian carries numbers natively", () => {
    expect(ltrRuns("۳ فایل و 12 خط تغییر کرد")).toEqual([]);
  });
  it("puts every character back: the runs join to the original text", () => {
    const text = "نسخهٔ 2.0 از vite-plugin-react و فایل package.json، سپس pnpm i.";
    expect(splitRuns(text).map((r) => r.text).join("")).toBe(text);
  });
  it("returns one plain run for text with no Latin", () => {
    expect(splitRuns("سلام دنیا")).toEqual([{ text: "سلام دنیا", ltr: false }]);
  });
});
