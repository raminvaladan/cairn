/**
 * Every menu, popover, picker, palette and dialog is a layer on one stack, so dismissal works the same everywhere
 * (brief §6.7: every menu and popover closes on an outside click and on Escape):
 *
 * - Escape closes the top layer only. A menu open inside a dialog closes first; the next Escape closes the dialog.
 * - A press outside the top layer closes it. A press inside a lower layer (the dialog under a menu) closes only the
 *   layers above it; a press inside the top layer, or on its trigger, closes nothing (the trigger toggles it itself).
 *
 * The decision is a pure function of the stack and the press target, tested in layers.test.ts; `installLayerKeys`
 * wires it to the document once.
 */

export type DismissReason = "escape" | "outside";

export interface Layer {
  id: number;
  /** True when `target` is inside the layer or its trigger. */
  contains: (target: unknown) => boolean;
  onDismiss: (reason: DismissReason) => void;
  /** A modal layer (a dialog) is never closed by a press outside it when `closeOnOutside` is false. */
  closeOnOutside: boolean;
  /** Menus and pickers may occupy a portal above the next dialog. */
  floating?: boolean;
}

/**
 * Which layers a press closes: the top one, when the press is outside it (and it closes on outside presses). One
 * layer per press, so a click beside a menu open in a dialog closes the menu, not the dialog under it as well.
 */
export function layersToCloseOnPress(stack: readonly Layer[], target: unknown): Layer[] {
  const top = stack[stack.length - 1];
  if (!top || !top.closeOnOutside || top.contains(target)) return [];
  return [top];
}

/** Which layer Escape closes: the top one. */
export function layerToCloseOnEscape(stack: readonly Layer[]): Layer | undefined {
  return stack[stack.length - 1];
}

const stack: Layer[] = [];
const floatingListeners = new Set<() => void>();
let nextId = 1;
let installed = false;

export function pushLayer(layer: Omit<Layer, "id">): () => void {
  const entry: Layer = { ...layer, id: nextId++ };
  stack.push(entry);
  if (entry.floating) for (const listener of floatingListeners) listener();
  installLayerKeys();
  return () => {
    const at = stack.findIndex((l) => l.id === entry.id);
    if (at < 0) return;
    stack.splice(at, 1);
    if (entry.floating) for (const listener of floatingListeners) listener();
  };
}

export function topLayerId(): number | undefined {
  return stack[stack.length - 1]?.id;
}

export function layerCount(): number {
  return stack.length;
}

/** Native views need to step aside while a renderer popover is over them. */
export function hasFloatingLayer(): boolean {
  return stack.some((entry) => entry.floating);
}

export function onFloatingLayerChange(listener: () => void): () => void {
  floatingListeners.add(listener);
  return () => floatingListeners.delete(listener);
}

/** Close existing floating panels before a new dialog takes focus. */
export function dismissFloatingLayers(): void {
  for (const layer of stack.filter((entry) => entry.floating)) layer.onDismiss("outside");
}

function installLayerKeys(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const top = layerToCloseOnEscape(stack);
      if (!top) return;
      event.preventDefault();
      event.stopPropagation();
      top.onDismiss("escape");
    },
    true,
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      for (const layer of layersToCloseOnPress(stack, event.target)) layer.onDismiss("outside");
    },
    true,
  );
}
