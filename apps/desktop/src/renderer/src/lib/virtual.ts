/**
 * Windowing for the transcript (brief §7.6): of thousands of rows, only those in view (plus a margin) are in the
 * DOM. Rows have different heights, known only once drawn, so each row starts with an estimate and is corrected when
 * measured. Pure and framework-free, so it is unit-tested; `Transcript` (ui/transcript.tsx) drives it from React.
 *
 * Offsets are kept as a prefix-sum array rebuilt lazily after a measurement changes; finding the first row at a
 * scroll position is a binary search, so a scroll costs O(log n) and a burst of measurements costs one O(n) rebuild.
 */

export interface WindowRange {
  /** First row index to draw (inclusive). */
  start: number;
  /** Last row index to draw (exclusive). */
  end: number;
  /** Total height of all rows, for the scroll area. */
  totalHeight: number;
}

export class RowHeights {
  private heights: Float64Array;
  private measured: Uint8Array;
  private offsets: Float64Array;
  private dirtyFrom = 0;

  constructor(
    private count: number,
    private estimate: number,
  ) {
    this.heights = new Float64Array(count).fill(estimate);
    this.measured = new Uint8Array(count);
    this.offsets = new Float64Array(count + 1);
  }

  get length(): number {
    return this.count;
  }

  /** Grows or shrinks to `count` rows; rows kept keep their measurements, new rows start at the estimate. */
  resize(count: number): void {
    if (count === this.count) return;
    const heights = new Float64Array(count).fill(this.estimate);
    const measured = new Uint8Array(count);
    heights.set(this.heights.subarray(0, Math.min(count, this.count)));
    measured.set(this.measured.subarray(0, Math.min(count, this.count)));
    this.heights = heights;
    this.measured = measured;
    this.offsets = new Float64Array(count + 1);
    this.dirtyFrom = 0;
    this.count = count;
  }

  /** Records a drawn row's height. Returns true if it changed anything. */
  set(index: number, height: number): boolean {
    if (index < 0 || index >= this.count) return false;
    const h = Math.max(0, height);
    if (this.measured[index] === 1 && this.heights[index] === h) return false;
    this.heights[index] = h;
    this.measured[index] = 1;
    this.dirtyFrom = Math.min(this.dirtyFrom, index);
    return true;
  }

  isMeasured(index: number): boolean {
    return this.measured[index] === 1;
  }

  height(index: number): number {
    return this.heights[index] ?? this.estimate;
  }

  private settle(): void {
    if (this.dirtyFrom > this.count) return;
    for (let i = this.dirtyFrom; i < this.count; i++) this.offsets[i + 1] = this.offsets[i]! + this.heights[i]!;
    this.dirtyFrom = this.count + 1;
  }

  /** Distance from the top of the list to the top of row `index` (index === length gives the total height). */
  offset(index: number): number {
    this.settle();
    return this.offsets[Math.max(0, Math.min(index, this.count))]!;
  }

  total(): number {
    return this.offset(this.count);
  }

  /** The row under vertical position `y` (clamped to the list). */
  indexAt(y: number): number {
    this.settle();
    if (this.count === 0) return 0;
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.offsets[mid]! <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

/**
 * The rows to draw for a viewport at `scrollTop` with height `viewport`: every row that overlaps it, plus `overscan`
 * pixels above and below so a fast scroll does not show blank space before React draws the next rows.
 */
export function computeWindow(rows: RowHeights, scrollTop: number, viewport: number, overscan: number): WindowRange {
  const totalHeight = rows.total();
  if (rows.length === 0 || viewport <= 0) return { start: 0, end: 0, totalHeight };
  const top = Math.max(0, scrollTop - overscan);
  const bottom = Math.min(totalHeight, scrollTop + viewport + overscan);
  const start = rows.indexAt(top);
  let end = rows.indexAt(Math.max(top, bottom - 0.5)) + 1;
  end = Math.min(rows.length, Math.max(end, start + 1));
  return { start, end, totalHeight };
}

/**
 * When a row above the viewport changes height after it is measured, the content under the reader would jump.
 * Returns how far to move scrollTop so the first visible row stays where it was: the change in that row's offset.
 */
export function anchorShift(beforeOffset: number, afterOffset: number): number {
  return afterOffset - beforeOffset;
}

/** True when the view is at (or within `slack` px of) the bottom: new rows should keep it pinned there. */
export function isAtBottom(scrollTop: number, viewport: number, totalHeight: number, slack = 24): boolean {
  return totalHeight - (scrollTop + viewport) <= slack;
}

/**
 * Whether the transcript still follows its end after a scroll event. At the end it does. Away from it, a view that was
 * following keeps following when the event is the list's own (`ownTop`: where the list last put scrollTop to follow
 * the end, within a pixel): what moved it off the end was the page changing size, not a scroll. Any other scroll (the
 * person's wheel, keys or scroll bar, a row brought into view, a script) is judged by the gap alone, as before.
 *
 * Why (Q1, the supervisor's gate on 870e40b, p8.spec.ts:205): a message queued while the checks ran made the queue
 * appear above the composer; the transcript's viewport shrank from 544 to 493 px with scrollTop unchanged, 51 px from
 * the end, past the 24 px slack. A scroll event read in that moment (the list's own scroll to the end, as rows are
 * measured) unpinned the view by the gap alone. The rows that came next (learning mode's explanation, the queued
 * message and its answer) were drawn below the window, the virtual list kept them out of the DOM, and the person saw
 * the work stop at the proof card with the queue gone, though the core had sent the message and the model answered it.
 */
export function followsBottom(was: boolean, ownTop: number | undefined, scrollTop: number, viewport: number, totalHeight: number, slack = 24): boolean {
  if (isAtBottom(scrollTop, viewport, totalHeight, slack)) return true;
  return was && ownTop !== undefined && Math.abs(scrollTop - ownTop) <= 1;
}
