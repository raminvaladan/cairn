/**
 * Who may move. A moving logo in more than one place at a time is noise, so the frame's marks share one "motion
 * slot": the highest-priority visible claim holds it (the launch opening outranks a state indicator), ties go to the
 * earliest claim, and every other mark stays still until the slot is free. The gallery's specimens opt out.
 */
import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type RefObject } from "react";

interface Claim {
  id: number;
  priority: number;
}

let claims: Claim[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function holder(): number | undefined {
  let best: Claim | undefined;
  for (const c of claims) if (!best || c.priority > best.priority || (c.priority === best.priority && c.id < best.id)) best = c;
  return best?.id;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const l of listeners) l();
}

/** Claims the slot while `wants` is true; returns whether this caller holds it. */
export function useMotionSlot(wants: boolean, priority: number): boolean {
  const [id] = useState(() => nextId++);
  // Before paint, so a mark that wins the slot at mount never shows a still frame first.
  useLayoutEffect(() => {
    if (!wants) return;
    claims = [...claims, { id, priority }];
    notify();
    return () => {
      claims = claims.filter((c) => c.id !== id);
      notify();
    };
  }, [wants, priority, id]);
  return useSyncExternalStore(subscribe, () => holder() === id);
}

/** Whether `ref` is on screen (in the viewport) and the page itself is visible (not minimised or hidden). */
export function useOnScreen(ref: RefObject<Element | null>): boolean {
  const [inView, setInView] = useState(true);
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const onVisibility = () => setPageVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    const observer = new IntersectionObserver((entries) => {
      for (const e of entries) setInView(e.isIntersecting);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return inView && pageVisible;
}
