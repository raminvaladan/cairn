import { describe, expect, it } from "vitest";
import { layerToCloseOnEscape, layersToCloseOnPress, type Layer } from "./layers";

/** A layer that "contains" the targets named in `inside` (targets are plain strings here). */
function layer(id: number, inside: string[], closeOnOutside = true): Layer {
  return { id, contains: (t) => inside.includes(t as string), onDismiss: () => {}, closeOnOutside };
}

describe("layersToCloseOnPress", () => {
  const dialog = layer(1, ["dialog", "dialog-button", "menu-trigger"]);
  const menu = layer(2, ["menu", "menu-item", "menu-trigger"]);

  it("closes the top layer when the press is outside it", () => {
    expect(layersToCloseOnPress([menu], "page").map((l) => l.id)).toEqual([2]);
  });
  it("closes nothing when the press is inside the top layer or on its trigger", () => {
    expect(layersToCloseOnPress([menu], "menu-item")).toEqual([]);
    expect(layersToCloseOnPress([menu], "menu-trigger")).toEqual([]);
  });
  it("closes only the menu when the press lands in the dialog under it", () => {
    expect(layersToCloseOnPress([dialog, menu], "dialog-button").map((l) => l.id)).toEqual([2]);
  });
  it("closes one layer per press even when the press is outside all of them", () => {
    expect(layersToCloseOnPress([dialog, menu], "page").map((l) => l.id)).toEqual([2]);
    expect(layersToCloseOnPress([dialog], "page").map((l) => l.id)).toEqual([1]);
  });
  it("keeps a layer that asks not to close on outside presses", () => {
    expect(layersToCloseOnPress([layer(3, [], false)], "page")).toEqual([]);
  });
  it("does nothing with no layers", () => {
    expect(layersToCloseOnPress([], "page")).toEqual([]);
  });
});

describe("layerToCloseOnEscape", () => {
  it("is the top layer", () => {
    const a = layer(1, []);
    const b = layer(2, []);
    expect(layerToCloseOnEscape([a, b])?.id).toBe(2);
    expect(layerToCloseOnEscape([a])?.id).toBe(1);
    expect(layerToCloseOnEscape([])).toBeUndefined();
  });
});
