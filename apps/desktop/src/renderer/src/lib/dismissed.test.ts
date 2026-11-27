// Close button on composer notices: a dismissed notice stays hidden for this session only. Hiding never revokes anything.
import { expect, it } from "vitest";
import { dismiss, dismissKey, isDismissed } from "./dismissed";

const memory = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
};

it("a dismissed notice stays hidden for its key and only its key", () => {
  const store = memory();
  const key = dismissKey("standing", "s1:files");
  expect(isDismissed(key, store)).toBe(false);
  dismiss(key, store);
  expect(isDismissed(key, store)).toBe(true);
  expect(isDismissed(dismissKey("standing", "s2:files"), store)).toBe(false);
  expect(isDismissed(dismissKey("signin-ends", "s1:files"), store)).toBe(false);
});

it("a storage that throws does not break dismissing", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
  };
  expect(() => dismiss("cairn.dismissed.x.y", broken)).not.toThrow();
  expect(isDismissed("cairn.dismissed.x.y", broken)).toBe(false);
});
