import { describe, expect, it } from "vitest";
import { gitHubOrigin, isGitHubPage } from "./github-link.js";

describe("the window opens GitHub's pages only (P12)", () => {
  it("allows github.com pages and nothing else in a release", () => {
    expect(isGitHubPage("https://github.com/login/device", {})).toBe(true);
    expect(isGitHubPage("https://github.com/upfork/cairn/pull/1", {})).toBe(true);
    for (const bad of ["http://github.com/login/device", "https://github.com.evil.example/x", "https://evil.example/https://github.com", "https://user:pw@github.com/x", "file:///C:/Windows/notepad.exe", "javascript:alert(1)", "not a url"]) expect(isGitHubPage(bad, {}), bad).toBe(false);
  });
  it("uses the stand-in's origin only when it is https or this machine", () => {
    expect(gitHubOrigin({ CAIRN_GITHUB_WEB_URL: "http://127.0.0.1:7312" })).toBe("http://127.0.0.1:7312");
    expect(isGitHubPage("http://127.0.0.1:7312/login/device", { CAIRN_GITHUB_WEB_URL: "http://127.0.0.1:7312" })).toBe(true);
    expect(isGitHubPage("https://github.com/x", { CAIRN_GITHUB_WEB_URL: "http://127.0.0.1:7312" })).toBe(false);
    expect(gitHubOrigin({ CAIRN_GITHUB_WEB_URL: "http://example.com" })).toBe("https://github.com");
  });
});
