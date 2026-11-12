import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RowHeights, computeWindow, isAtBottom } from "../lib/virtual";
import { cx } from "./presence";

const OVERSCAN_PX = 600;

/**
 * The session's transcript, virtualised (brief §7.6): of thousands of events only the rows in view, plus 600 px
 * above and below, are in the DOM. Rows are measured as they are drawn (one ResizeObserver for all of them) and the
 * windowing math is lib/virtual.ts. When a row above the view changes height, the scroll position moves by the same
 * amount so what the reader is looking at does not jump; at the bottom, new rows keep the view pinned there.
 *
 * Assistive technology gets the WAI-ARIA feed pattern: `role="feed"`, each row an `article` with its position and the
 * set size, so a screen reader knows where it is in a list that is not all in the DOM. The scroller takes the focus
 * and scrolls with the arrows, Page Up/Down, Home and End, natively.
 */
export function Transcript({
  count,
  estimate = 72,
  renderRow,
  rowKey,
  label,
  stickToBottom = true,
  className,
  scrollerRef: outerRef,
}: {
  count: number;
  estimate?: number;
  renderRow: (index: number) => ReactNode;
  rowKey: (index: number) => string;
  label: string;
  stickToBottom?: boolean;
  className?: string;
  scrollerRef?: (el: HTMLDivElement | null) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => new RowHeights(count, estimate), [estimate]);
  rows.resize(count);
  const [view, setView] = useState({ top: 0, height: 0 });
  const [, setVersion] = useState(0);
  const pinned = useRef(stickToBottom);
  const frame = useRef(0);

  // Viewport size.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setView({ top: el.scrollTop, height: el.clientHeight }));
    ro.observe(el);
    setView({ top: el.scrollTop, height: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Row heights, measured once per change; a change above the view moves the scroll position with it.
  const measure = useMemo(
    () =>
      new ResizeObserver((entries) => {
        const el = scroller.current;
        if (!el) return;
        const firstVisible = rows.indexAt(el.scrollTop);
        const before = rows.offset(firstVisible);
        let changed = false;
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset["index"]);
          const height = entry.borderBoxSize[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight;
          if (rows.set(index, height)) changed = true;
        }
        if (!changed) return;
        if (inner.current) inner.current.style.height = `${rows.total()}px`;
        if (pinned.current) {
          el.scrollTop = el.scrollHeight;
        } else {
          const shift = rows.offset(firstVisible) - before;
          if (shift !== 0) el.scrollTop += shift;
        }
        setVersion((v) => v + 1);
      }),
    [rows],
  );
  useEffect(() => () => measure.disconnect(), [measure]);

  const onScroll = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const el = scroller.current;
      if (!el) return;
      pinned.current = stickToBottom && isAtBottom(el.scrollTop, el.clientHeight, el.scrollHeight);
      setView({ top: el.scrollTop, height: el.clientHeight });
    });
  }, [stickToBottom]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  // Start at the bottom, and stay there as rows arrive while pinned.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [count]);

  const { start, end, totalHeight } = computeWindow(rows, view.top, view.height || 800, OVERSCAN_PX);
  const items: ReactNode[] = [];
  for (let i = start; i < end; i++) {
    items.push(<Row key={rowKey(i)} index={i} top={rows.offset(i)} count={count} observer={measure} render={renderRow} />);
  }

  return (
    <div
      ref={(el) => {
        scroller.current = el;
        outerRef?.(el);
      }}
      onScroll={onScroll}
      tabIndex={0}
      role="feed"
      aria-label={label}
      aria-busy="false"
      data-testid="transcript"
      data-rendered={end - start}
      className={cx("relative min-h-0 overflow-y-auto overscroll-contain outline-offset-[-2px] [overflow-anchor:none]", className)}
    >
      <div ref={inner} className="relative w-full" style={{ height: `${totalHeight}px` }}>
        {items}
      </div>
    </div>
  );
}

const Row = memo(function Row({
  index,
  top,
  count,
  observer,
  render,
}: {
  index: number;
  top: number;
  count: number;
  observer: ResizeObserver;
  render: (index: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    observer.observe(el);
    return () => observer.unobserve(el);
  }, [observer]);
  return (
    <div
      ref={ref}
      role="article"
      aria-posinset={index + 1}
      aria-setsize={count}
      data-index={index}
      className="absolute inset-x-0 top-0"
      style={{ transform: `translateY(${top}px)` }}
    >
      {render(index)}
    </div>
  );
});
