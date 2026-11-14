import { describe, expect, it } from "vitest";
import { callbackFromArgv, isUpForkPage, upforkOrigin } from "./upfork-link.js";

describe("UpFork in main (P9)", () => {
  it("opens only UpFork's own site, at its configured origin", () => {
    expect(upforkOrigin({})).toBe("https://upfork.dev");
    expect(isUpForkPage("https://upfork.dev/oauth/authorize?client_id=cairn", {})).toBe(true);
    expect(isUpForkPage("https://upfork.dev.evil.example/oauth/authorize", {})).toBe(false);
    expect(isUpForkPage("https://user:pw@upfork.dev/", {})).toBe(false);
    expect(isUpForkPage("http://127.0.0.1:7312/lessons/L-P9AA", { CAIRN_UPFORK_URL: "http://127.0.0.1:7312" })).toBe(true);
    expect(upforkOrigin({ CAIRN_UPFORK_URL: "http://10.0.0.5" })).toBe("https://upfork.dev");
  });
  it("takes only cairn://auth/callback from a second instance's arguments", () => {
    expect(callbackFromArgv(["Cairn.exe", "--x", "cairn://auth/callback?code=a&state=b"])).toBe("cairn://auth/callback?code=a&state=b");
    expect(callbackFromArgv(["Cairn.exe", "cairn://other/path?code=a"])).toBeUndefined();
    expect(callbackFromArgv(["Cairn.exe", `cairn://auth/callback?${"x".repeat(5000)}`])).toBeUndefined();
    expect(callbackFromArgv(["Cairn.exe"])).toBeUndefined();
  });
});
