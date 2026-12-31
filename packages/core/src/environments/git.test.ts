import { expect, it, vi } from "vitest";
import { readHead, type git } from "./git.js";

const missing = { ok: false, code: 1, stdout: "", stderr: "" };

it("confirms a failed HEAD read before ruling out a worktree", async () => {
  const commit = "a".repeat(40);
  const run = vi.fn<typeof git>()
    .mockResolvedValueOnce(missing)
    .mockResolvedValueOnce({ ok: true, code: 0, stdout: commit + "\n", stderr: "" });
  expect(await readHead("fixture", run)).toEqual({ commit });
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[1]?.[0]).toEqual(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
});

it("distinguishes a missing commit from a failed Git process", async () => {
  const run = vi.fn<typeof git>().mockResolvedValue(missing);
  expect(await readHead("fixture", run)).toEqual({ why: expect.stringContaining("no commit yet") });
  run.mockResolvedValue({ ok: false, code: 128, stdout: "", stderr: "fatal" });
  expect(await readHead("fixture", run)).toEqual({ why: expect.stringContaining("could not verify") });
  expect(run).toHaveBeenCalledTimes(4);
});
