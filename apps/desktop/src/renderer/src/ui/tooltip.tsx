import { cloneElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";

type Placement = "top" | "bottom" | "left" | "right";

/** Small accessible tooltip for app controlled triggers. The trigger must remain keyboard focusable. */
export function Tooltip({ children, content, placement = "top", delay = 450, className = "" }: {
  children: ReactElement<{ "aria-describedby"?: string; ref?: Ref<HTMLElement> }>;
  content: ReactNode;
  placement?: Placement;
  delay?: number;
  className?: string;
}) {
  const id = useId();
  const trigger = useRef<HTMLElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: Placement }>();

  const close = () => { if (timer.current) clearTimeout(timer.current); timer.current = undefined; setOpen(false); };
  const show = (immediate: boolean) => {
    if (timer.current) clearTimeout(timer.current);
    if (immediate) setOpen(true);
    else timer.current = setTimeout(() => setOpen(true), Math.max(0, delay));
  };

  useEffect(() => {
    if (!open || !trigger.current) return;
    const node = trigger.current;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      const tip = document.getElementById(id);
      const width = tip?.offsetWidth ?? 180;
      const height = tip?.offsetHeight ?? 36;
      const gap = 8;
      let place = placement;
      if (place === "top" && rect.top < height + gap) place = "bottom";
      if (place === "bottom" && innerHeight - rect.bottom < height + gap) place = "top";
      if (place === "left" && rect.left < width + gap) place = "right";
      if (place === "right" && innerWidth - rect.right < width + gap) place = "left";
      const top = place === "top" ? rect.top - height - gap : place === "bottom" ? rect.bottom + gap : rect.top + (rect.height - height) / 2;
      const left = place === "left" ? rect.left - width - gap : place === "right" ? rect.right + gap : rect.left + (rect.width - width) / 2;
      setCoords({ top: Math.max(8, Math.min(innerHeight - height - 8, top)), left: Math.max(8, Math.min(innerWidth - width - 8, left)), placement: place });
    };
    measure();
    addEventListener("resize", measure);
    addEventListener("scroll", measure, true);
    return () => { removeEventListener("resize", measure); removeEventListener("scroll", measure, true); };
  }, [open, id, placement]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const child = children as ReactElement<Record<string, unknown>>;
  const originalRef = children.props.ref as ((node: HTMLElement | null) => void) | { current: HTMLElement | null } | undefined;
  return <>
    {cloneElement(child, {
      ref: (node: HTMLElement | null) => { trigger.current = node; if (typeof originalRef === "function") originalRef(node); else if (originalRef) originalRef.current = node; },
      "aria-describedby": open ? [child.props["aria-describedby"], id].filter(Boolean).join(" ") : child.props["aria-describedby"],
      onPointerEnter: (event: React.PointerEvent) => { (child.props["onPointerEnter"] as ((e: React.PointerEvent) => void) | undefined)?.(event); show(false); },
      onPointerLeave: (event: React.PointerEvent) => { (child.props["onPointerLeave"] as ((e: React.PointerEvent) => void) | undefined)?.(event); close(); },
      onFocus: (event: React.FocusEvent) => { (child.props["onFocus"] as ((e: React.FocusEvent) => void) | undefined)?.(event); show(true); },
      onBlur: (event: React.FocusEvent) => { (child.props["onBlur"] as ((e: React.FocusEvent) => void) | undefined)?.(event); close(); },
      onKeyDown: (event: React.KeyboardEvent) => { (child.props["onKeyDown"] as ((e: React.KeyboardEvent) => void) | undefined)?.(event); if (event.key === "Escape") close(); },
    })}
    {open && createPortal(<div id={id} role="tooltip" className={`fixed z-[100] max-w-[min(20rem,calc(100vw-1rem))] rounded-md border border-border bg-popover px-2 py-1 text-[11px] leading-snug text-popover-foreground shadow-md motion-safe:animate-pop-in motion-reduce:animate-none ${className}`} style={coords ? { top: coords.top, left: coords.left } : { visibility: "hidden" }} dir="auto">{content}</div>, document.body)}
  </>;
}
