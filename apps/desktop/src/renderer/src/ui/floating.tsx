import { useLayoutEffect, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cx } from "./presence";

const GAP = 6;
const MARGIN = 8;

export type Side = "below" | "above";

/**
 * A panel beside `anchor`, as UpFork's floating panels are (frontend/src/components/floating.tsx): at least as wide
 * as `minWidth`, lined up with the anchor's start or end, kept inside the window, below the anchor or above it,
 * whichever has room (`prefer` breaks the tie). It is placed before it is painted and follows the anchor as anything
 * scrolls or the window resizes, by writing its style through the CSSOM (allowed by the CSP, unlike a style
 * attribute in markup). It pops out of the side it opens from.
 */
export function FloatingPanel({
  anchor,
  panelRef,
  minWidth = 0,
  matchWidth = false,
  maxHeight = 360,
  align = "start",
  prefer = "below",
  state,
  onAnimationEnd,
  className,
  children,
  ...rest
}: {
  anchor: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  minWidth?: number;
  /** As wide as the anchor (a picker under its field). */
  matchWidth?: boolean;
  maxHeight?: number;
  align?: "start" | "end";
  prefer?: Side;
  state: "open" | "closed";
  onAnimationEnd?: () => void;
  className?: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "className" | "children" | "style">) {
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const place = () => {
      const target = anchor.current;
      if (!target) return;
      const rect = target.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      const width = Math.min(matchWidth ? Math.max(rect.width, minWidth) : minWidth, vw - MARGIN * 2);
      const left = Math.min(Math.max(align === "end" ? rect.right - width : rect.left, MARGIN), vw - width - MARGIN);
      const below = vh - rect.bottom - GAP - MARGIN;
      const above = rect.top - GAP - MARGIN;
      const fits = Math.min(maxHeight, 200);
      const down = prefer === "below" ? below >= fits || below >= above : !(above >= fits || above >= below);
      panel.style.left = `${left}px`;
      panel.style.width = `${width}px`;
      panel.style.top = down ? `${rect.bottom + GAP}px` : "";
      panel.style.bottom = down ? "" : `${vh - rect.top + GAP}px`;
      panel.style.maxHeight = `${Math.max(120, Math.min(maxHeight, down ? below : above))}px`;
      panel.dataset["placement"] = down ? "below" : "above";
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, panelRef, minWidth, matchWidth, maxHeight, align, prefer]);

  return createPortal(
    <div
      ref={panelRef}
      inert={state === "closed"}
      data-state={state}
      data-anim="pop"
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) onAnimationEnd?.();
      }}
      className={cx(
        "fixed z-[65] flex origin-top flex-col overflow-hidden rounded-xl border bg-card text-foreground shadow-pop",
        className,
      )}
      {...rest}
    >
      {children}
    </div>,
    document.body,
  );
}
