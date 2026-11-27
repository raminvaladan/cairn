import { describe, expect, it } from "vitest";
import { childEnvironment } from "./run-command.js";

describe("run_command's child environment on Windows", () => {
  it("keeps the per-user and program folders package managers need, and still drops the app's own variables", () => {
    const source = {
      PATH: "C:\\bin",
      APPDATA: "C:\\Users\\a\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
      ProgramData: "C:\\ProgramData",
      ProgramFiles: "C:\\Program Files",
      "ProgramFiles(x86)": "C:\\Program Files (x86)",
      CAIRN_SECRET: "PLACEHOLDER-not-a-key",
      SOME_TOKEN: "PLACEHOLDER-other",
    };
    const env = childEnvironment({ commandEnv: {} } as never, source);
    expect(env).toMatchObject({ APPDATA: source.APPDATA, LOCALAPPDATA: source.LOCALAPPDATA, ProgramData: source.ProgramData, ProgramFiles: source.ProgramFiles, "ProgramFiles(x86)": source["ProgramFiles(x86)"] });
    expect(env).not.toHaveProperty("CAIRN_SECRET");
    expect(env).not.toHaveProperty("SOME_TOKEN");
  });
});
