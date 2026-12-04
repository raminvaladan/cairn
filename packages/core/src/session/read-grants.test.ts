import { describe, expect, it } from "vitest";
import { explicitlyNamesPath, ReadFolderGrants } from "./read-grants.js";

describe("explicitlyNamesPath", () => {
  it("matches a complete quoted Windows path case-insensitively", () => {
    expect(explicitlyNamesPath('Please inspect "C:\\Users\\Ramin\\My Logs"', "c:/users/ramin/my logs")).toBe(true);
  });

  it("rejects substrings and basenames", () => {
    expect(explicitlyNamesPath("Inspect C:\\Users\\Ramin\\logs-old", "C:\\Users\\Ramin\\logs")).toBe(false);
    expect(explicitlyNamesPath("Inspect logs", "C:\\Users\\Ramin\\logs")).toBe(false);
  });

  it("does not infer permission from a different symlink spelling", () => {
    expect(explicitlyNamesPath("Inspect C:\\Users\\Ramin\\shortcut", "C:\\Users\\Ramin\\real-folder")).toBe(false);
  });

  it("rejects non-absolute paths", () => {
    expect(explicitlyNamesPath("Inspect logs", "logs")).toBe(false);
  });
});

describe("ReadFolderGrants turn lifetime", () => {
  it("clears once grants at turn end while preserving session grants", () => {
    const grants = new ReadFolderGrants();
    grants.grant("s", "turn-1", "C:\\logs", "once");
    grants.grant("s", "turn-1", "C:\\shared", "session");
    grants.clearTurn("s", "turn-1");
    expect(grants.allows("s", "turn-2", "C:\\logs\\app.log")).toBe(false);
    expect(grants.allows("s", "turn-2", "C:\\shared\\app.log")).toBe(true);
  });
});
