import { useEffect, useRef, useState } from "react";

export function usePaneWidth(key: string, initial: number) {
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key));
      return Number.isFinite(saved) && saved > 0 ? saved : initial;
    } catch { return initial; }
  });
  useEffect(() => {
    const timer = setTimeout(() => {
      try { localStorage.setItem(key, String(width)); } catch { /* Storage is optional. */ }
    }, 180);
    return () => clearTimeout(timer);
  }, [key, width]);
  return [width, setWidth] as const;
}

export function PaneDivider({ target, label, width, min, max, direction, onResize }: {
  target: string;
  label: string;
  width: number;
  min: number;
  max: number;
  direction: 1 | -1;
  onResize: (width: number) => void;
}) {
  const drag = useRef<{ id: number; x: number; width: number } | undefined>(undefined);
  const set = (next: number) => onResize(Math.max(min, Math.min(max, next)));
  return <div
    className="pane-divider"
    role="separator"
    aria-label={label}
    aria-orientation="vertical"
    aria-controls={target}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={width}
    tabIndex={0}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, width };
      event.preventDefault();
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      if (start?.id === event.pointerId) set(start.width + direction * (event.clientX - start.x));
    }}
    onLostPointerCapture={() => { drag.current = undefined; }}
    onKeyDown={(event) => {
      const next = {
        ArrowLeft: width - 16 * direction,
        ArrowRight: width + 16 * direction,
        Home: min,
        End: max,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      set(next);
    }}
  />;
}
