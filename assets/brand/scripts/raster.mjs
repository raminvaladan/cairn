// @ts-check
/**
 * The brand pipeline's own rasteriser: fills closed outlines (cubic Béziers flattened to polygons) with
 * anti-aliasing, so the icon sizes are drawn from the SVG's exact geometry with no image dependency.
 * Coverage is computed per pixel from 16 sub-rows, each with exact horizontal span coverage (nonzero winding).
 */

/** @typedef {[number, number]} Point */
/** @typedef {{ start: Point, curves: Array<[Point, Point, Point]> }} Outline  one closed path: cubic segments */

/**
 * Parses the subset of SVG path data the mark uses: M, C, Z (absolute).
 * @param {string} d
 * @returns {Outline}
 */
export function parsePath(d) {
  const tokens = d.match(/[MCZ]|-?\d*\.?\d+(?:e-?\d+)?/gi) ?? [];
  let i = 0;
  const num = () => Number(tokens[i++]);
  /** @type {Point} */
  let start = [0, 0];
  /** @type {Array<[Point, Point, Point]>} */
  const curves = [];
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === "M") start = [num(), num()];
    else if (cmd === "C") {
      while (i < tokens.length && !/[MCZ]/i.test(tokens[i] ?? "")) curves.push([[num(), num()], [num(), num()], [num(), num()]]);
    } else if (cmd === "Z" || cmd === "z") break;
    else throw new Error(`Unsupported path command ${cmd}`);
  }
  return { start, curves };
}

/**
 * Flattens an outline to a polygon, applying `map` to every point.
 * @param {Outline} outline
 * @param {(p: Point) => Point} map
 * @param {number} [steps]
 * @returns {Point[]}
 */
export function flatten(outline, map, steps = 48) {
  /** @type {Point[]} */
  const pts = [];
  let p0 = outline.start;
  for (const [c1, c2, p3] of outline.curves) {
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const u = 1 - t;
      const x = u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p3[0];
      const y = u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p3[1];
      pts.push(map([x, y]));
    }
    p0 = p3;
  }
  return pts;
}

/**
 * Coverage (0..1) of each pixel of a width×height grid by the union of the polygons (nonzero winding).
 * @param {number} width
 * @param {number} height
 * @param {Point[][]} polygons
 * @returns {Float32Array}
 */
export function coverage(width, height, polygons) {
  const SUB = 16;
  const out = new Float32Array(width * height);
  /** @type {Array<[number, number, number, number, number]>} x0,y0,x1,y1,dir */
  const edges = [];
  for (const poly of polygons) {
    for (let k = 0; k < poly.length; k++) {
      const a = /** @type {Point} */ (poly[k]);
      const b = /** @type {Point} */ (poly[(k + 1) % poly.length]);
      if (a[1] === b[1]) continue;
      edges.push(a[1] < b[1] ? [a[0], a[1], b[0], b[1], 1] : [b[0], b[1], a[0], a[1], -1]);
    }
  }
  const row = new Float32Array(width + 1);
  for (let y = 0; y < height; y++) {
    row.fill(0);
    for (let s = 0; s < SUB; s++) {
      const sy = y + (s + 0.5) / SUB;
      /** @type {Array<[number, number]>} */
      const xs = [];
      for (const [x0, y0, x1, y1, dir] of edges) {
        if (sy < y0 || sy >= y1) continue;
        xs.push([x0 + ((sy - y0) / (y1 - y0)) * (x1 - x0), dir]);
      }
      xs.sort((p, q) => p[0] - q[0]);
      let wind = 0;
      for (let k = 0; k < xs.length - 1; k++) {
        wind += /** @type {[number, number]} */ (xs[k])[1];
        if (wind === 0) continue;
        const a = Math.max(0, /** @type {[number, number]} */ (xs[k])[0]);
        const b = Math.min(width, /** @type {[number, number]} */ (xs[k + 1])[0]);
        if (b <= a) continue;
        // Exact horizontal coverage of the span [a, b) on this sub-row.
        const ia = Math.floor(a);
        const ib = Math.floor(b);
        if (ia === ib) row[ia] = (row[ia] ?? 0) + (b - a);
        else {
          row[ia] = (row[ia] ?? 0) + (ia + 1 - a);
          for (let x = ia + 1; x < ib; x++) row[x] = (row[x] ?? 0) + 1;
          if (ib < width) row[ib] = (row[ib] ?? 0) + (b - ib);
        }
      }
    }
    for (let x = 0; x < width; x++) out[y * width + x] = Math.min(1, (row[x] ?? 0) / SUB);
  }
  return out;
}
