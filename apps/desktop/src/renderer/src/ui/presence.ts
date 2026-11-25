import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { pushLayer, type DismissReason } from "../lib/layers";

/** Joins class names, skipping falsy ones. */
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Keeps a layer mounted while its exit animation plays, so it never vanishes in one frame (brief §6.7). `state` is
 * "open" while shown and "closed" during the exit; the CSS in styles/app.css picks the animation from it. The layer
 * unmounts on its own `animationend`, or after `exitMs` if none fires (reduced motion plays 1 ms animations).
 */
export function usePresence(open: boolean, exitMs = 180): { mounted: boolean; state: "open" | "closed"; onAnimationEnd: () => void } {
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState<"open" | "closed">(open ? "open" : "closed");
  const timer = useRef<number | undefined>(undefined);

  // Adjusting state while rendering when `open` changes (React's documented pattern, no effect needed).
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setMounted(true);
      setState("open");
    } else {
      setState("closed");
    }
  }

  useEffect(() => {
    if (open || !mounted) return;
    timer.current = window.setTimeout(() => setMounted(false), prefersReducedMotion() ? 0 : exitMs + 60);
    return () => window.clearTimeout(timer.current);
  }, [open, mounted, exitMs]);

  return {
    mounted,
    state,
    onAnimationEnd: () => {
      if (!open) setMounted(false);
    },
  };
}

/**
 * Puts an open layer on the dismissal stack (lib/layers.ts): Escape closes it, and so does a press outside every
 * element in `inside` (the layer and its trigger).
 */
export function useLayer(
  open: boolean,
  inside: RefObject<HTMLElement | null>[],
  onDismiss: (reason: DismissReason) => void,
  { closeOnOutside = true, floating = false }: { closeOnOutside?: boolean; floating?: boolean } = {},
): void {
  const latest = useRef({ inside, onDismiss });
  useLayoutEffect(() => {
    latest.current = { inside, onDismiss };
  });
  useEffect(() => {
    if (!open) return;
    return pushLayer({
      closeOnOutside,
      floating,
      contains: (target) => target instanceof Node && latest.current.inside.some((ref) => ref.current?.contains(target)),
      onDismiss: (reason) => latest.current.onDismiss(reason),
    });
  }, [open, closeOnOutside, floating]);
}

let scrimsUp = 0;
const scrimListeners = new Set<(count: number) => void>();

/** How many modal scrims are up, and a way to hear when that changes (the browser pane steps aside under one). */
export function scrimCount(): number {
  return scrimsUp;
}
export function onScrimChange(listener: (count: number) => void): () => void {
  scrimListeners.add(listener);
  return () => scrimListeners.delete(listener);
}

/**
 * A modal scrim is up while `open`. The page's scrim covers the whole window, top bar included; Windows' caption
 * buttons sit outside the page, so main dims their backdrop in step (D-P2b-06). Counted, so a dialog over the palette
 * keeps it dimmed until the last one closes.
 */
export function useScrim(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    scrimsUp++;
    if (scrimsUp === 1) bridge()?.setScrim(true);
    for (const l of scrimListeners) l(scrimsUp);
    return () => {
      scrimsUp--;
      if (scrimsUp === 0) bridge()?.setScrim(false);
      for (const l of scrimListeners) l(scrimsUp);
    };
  }, [open]);
}

/** The preload bridge, or nothing when the page runs outside the app (a browser preview). */
export function bridge(): Window["cairn"] | undefined {
  return (window as { cairn?: Window["cairn"] }).cairn;
}
