import { describe, expect, it } from "vitest";
import { RowHeights, computeWindow, followsBottom, isAtBottom } from "./virtual";

describe("RowHeights", () => {
  it("starts every row at the estimate", () => {
    const rows = new RowHeights(5000, 40);
    expect(rows.total()).toBe(200_000);
    expect(rows.offset(10)).toBe(400);
    expect(rows.indexAt(399)).toBe(9);
    expect(rows.indexAt(400)).toBe(10);
  });
  it("moves every later offset when a row is measured", () => {
    const rows = new RowHeights(100, 40);
    expect(rows.set(3, 100)).toBe(true);
    expect(rows.set(3, 100)).toBe(false);
    expect(rows.offset(3)).toBe(120);
    expect(rows.offset(4)).toBe(220);
    expect(rows.total()).toBe(4060);
    expect(rows.indexAt(219)).toBe(3);
    expect(rows.isMeasured(3)).toBe(true);
    expect(rows.isMeasured(4)).toBe(false);
  });
  it("clamps positions outside the list", () => {
    const rows = new RowHeights(10, 20);
    expect(rows.indexAt(-50)).toBe(0);
    expect(rows.indexAt(1e9)).toBe(9);
  });
  it("keeps measurements when it grows, and new rows start at the estimate", () => {
    const rows = new RowHeights(2, 10);
    rows.set(0, 50);
    rows.resize(4);
    expect(rows.total()).toBe(50 + 10 + 10 + 10);
    rows.resize(1);
    expect(rows.total()).toBe(50);
  });
  it("ignores measurements of rows that do not exist", () => {
    const rows = new RowHeights(3, 10);
    expect(rows.set(-1, 5)).toBe(false);
    expect(rows.set(3, 5)).toBe(false);
  });
});

describe("computeWindow", () => {
  it("draws only the rows in view plus the overscan, of 5,000", () => {
    const rows = new RowHeights(5000, 40);
    const w = computeWindow(rows, 40 * 1000, 800, 200);
    // 800 px viewport = 20 rows; 200 px overscan = 5 rows each side.
    expect(w.start).toBe(995);
    expect(w.end).toBe(1025);
    expect(w.end - w.start).toBeLessThan(40);
    expect(w.totalHeight).toBe(200_000);
  });
  it("starts at the top and stops at the end", () => {
    const rows = new RowHeights(50, 40);
    expect(computeWindow(rows, 0, 400, 100)).toEqual({ start: 0, end: 13, totalHeight: 2000 });
    const atEnd = computeWindow(rows, 1600, 400, 100);
    expect(atEnd.end).toBe(50);
    expect(atEnd.start).toBe(37);
  });
  it("follows measured heights", () => {
    const rows = new RowHeights(100, 40);
    for (let i = 0; i < 10; i++) rows.set(i, 200);
    // The first 10 rows now fill 2,000 px, so at scrollTop 0 with a 1,000 px view only rows 0–5 show.
    const w = computeWindow(rows, 0, 1000, 0);
    expect(w).toEqual({ start: 0, end: 5, totalHeight: 2000 + 90 * 40 });
  });
  it("draws nothing for an empty list or a hidden view", () => {
    expect(computeWindow(new RowHeights(0, 40), 0, 500, 100)).toEqual({ start: 0, end: 0, totalHeight: 0 });
    expect(computeWindow(new RowHeights(10, 40), 0, 0, 100).end).toBe(0);
  });
  it("always draws at least one row when the view is inside the list", () => {
    const rows = new RowHeights(3, 1000);
    const w = computeWindow(rows, 1500, 10, 0);
    expect(w).toEqual({ start: 1, end: 2, totalHeight: 3000 });
  });
});

describe("isAtBottom", () => {
  it("is true within the slack of the end", () => {
    expect(isAtBottom(1000, 500, 1510)).toBe(true);
    expect(isAtBottom(1000, 500, 1600)).toBe(false);
  });
});

// Q1 (the supervisor's gate on 870e40b, p8.spec.ts:205): the numbers are the transcript's own, read in the packaged app
// at the moment a message was queued while the checks ran: following the end at scrollTop 999 in a 544 px viewport of a
// 1,543 px list, the queue appeared above the composer and the viewport became 493 px with scrollTop unchanged, 51 px
// from the end. A scroll event read then (the list's own scroll to the end, 999) unpinned the view, and every row after
// it stayed out of the DOM.
describe("followsBottom", () => {
  it("the list's own scroll keeps a following view following when the viewport shrank meanwhile (the composer grew)", () => {
    expect(isAtBottom(999, 493, 1543)).toBe(false);
    expect(followsBottom(true, 999, 999, 493, 1543)).toBe(true);
    expect(followsBottom(true, 999, 999.6, 493, 1543)).toBe(true);
  });
  it("any other scroll off the end stops it (the person, a row brought into view, a script), as before; the end starts it", () => {
    expect(followsBottom(true, 999, 900, 544, 1543)).toBe(false);
    expect(followsBottom(true, 999, 0, 544, 1543)).toBe(false);
    expect(followsBottom(true, undefined, 999, 493, 1543)).toBe(false);
    // Not following: the list's own position does not start it; reaching the end does.
    expect(followsBottom(false, 999, 999, 493, 1543)).toBe(false);
    expect(followsBottom(false, undefined, 999, 544, 1543)).toBe(true);
    // Within the slack of the end, as before.
    expect(followsBottom(false, undefined, 1000, 500, 1510)).toBe(true);
  });
});
