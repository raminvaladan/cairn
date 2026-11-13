import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { partitionFolder, removePartitionFolder, removePendingPartitions } from "./partition-cleanup.js";

let userData: string;
beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), "cairn-p11-ud-"));
});
afterEach(() => rmSync(userData, { recursive: true, force: true }));

describe("an environment's browser storage on disk (P11)", () => {
  it("finds the partition folder whatever its case, and only that one", () => {
    mkdirSync(join(userData, "Partitions", "env-01abcdefghjkmnpqrstvwxyz0"), { recursive: true });
    mkdirSync(join(userData, "Partitions", "env-OTHER"), { recursive: true });
    expect(partitionFolder(userData, "01ABCDEFGHJKMNPQRSTVWXYZ0")).toBe(join(userData, "Partitions", "env-01abcdefghjkmnpqrstvwxyz0"));
    expect(partitionFolder(userData, "01ABCDEFGHJKMNPQRSTVWXYZ9")).toBeUndefined();
  });

  it("deletes the folder, and never one outside Partitions or not named env-…", () => {
    const p = join(userData, "Partitions", "env-A");
    mkdirSync(join(p, "Local Storage"), { recursive: true });
    writeFileSync(join(p, "Cookies"), "placeholder");
    expect(removePartitionFolder(userData, p)).toBe(true);
    expect(existsSync(p)).toBe(false);
    const mine = join(userData, "Partitions", "not-env");
    mkdirSync(mine, { recursive: true });
    expect(removePartitionFolder(userData, mine)).toBe(false);
    expect(existsSync(mine)).toBe(true);
    expect(removePartitionFolder(userData, userData)).toBe(false);
    expect(existsSync(userData)).toBe(true);
  });

  it("deletes at the next start what was listed, and forgets the list", () => {
    const p = join(userData, "Partitions", "env-B");
    mkdirSync(p, { recursive: true });
    writeFileSync(join(userData, "pending-partition-removals.json"), JSON.stringify([p, join(userData, "elsewhere")]));
    expect(removePendingPartitions(userData)).toBe(1);
    expect(existsSync(p)).toBe(false);
    expect(existsSync(join(userData, "pending-partition-removals.json"))).toBe(false);
    expect(() => readFileSync(join(userData, "pending-partition-removals.json"))).toThrow();
  });
});
