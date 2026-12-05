import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";

type Placement = "top" | "bottom" | "left" | "right";
const OPPOSITE: Record<Placement, Placement> = { top: "bottom", bottom: "top", left: "right", right: "left" };

/** Small accessible tooltip for app controlled triggers. The trigger must remain keyboard focusable. */
export function Tooltip({ children, content, placement = "top", delay = 450, className = "", icon }: {
  children: ReactElement<{ "aria-describedby"?: string; ref?: Ref<HTMLElement> }>;
  content: ReactNode;
  placement?: Placement;
  delay?: number;
  className?: string;
  icon?: ReactNode;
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

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const node = trigger.current;
    const tip = document.getElementById(id);
    if (!tip) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = tip;
      const edge = 8;
      const gap = 8;
      const spare: Record<Placement, number> = {
        top: rect.top - height,
        bottom: innerHeight - rect.bottom - height,
        left: rect.left - width,
        right: innerWidth - rect.right - width,
      };
      const choices = new Set<Placement>([placement, OPPOSITE[placement], "right", "left", "top", "bottom"]);
      const place = [...choices].find((side) => spare[side] >= edge + gap)
        ?? [...choices].reduce((best, side) => spare[side] > spare[best] ? side : best, placement);
      const top = place === "top" ? rect.top - height - gap : place === "bottom" ? rect.bottom + gap : rect.top + (rect.height - height) / 2;
      const left = place === "left" ? rect.left - width - gap : place === "right" ? rect.right + gap : rect.left + (rect.width - width) / 2;
      setCoords({ top: Math.max(edge, Math.min(innerHeight - height - edge, top)), left: Math.max(edge, Math.min(innerWidth - width - edge, left)), placement: place });
    };
    measure();
    const resizing = new ResizeObserver(measure);
    resizing.observe(node);
    resizing.observe(tip);
    const visibility = new IntersectionObserver(([entry]) => { if (entry && !entry.isIntersecting) setOpen(false); });
    visibility.observe(node);
    addEventListener("resize", measure);
    addEventListener("scroll", measure, true);
    return () => { visibility.disconnect(); resizing.disconnect(); removeEventListener("resize", measure); removeEventListener("scroll", measure, true); };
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
    {open && createPortal(<div id={id} role="tooltip" data-side={coords?.placement} className={`cairn-tooltip ${className}`} style={coords ? { top: coords.top, left: coords.left } : { visibility: "hidden" }} dir="auto">
      {icon && <span aria-hidden="true" className="shrink-0 text-muted-foreground">{icon}</span>}
      <div className="min-w-0 [overflow-wrap:anywhere]">{content}</div>
    </div>, document.body)}
  </>;
}
