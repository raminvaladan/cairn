// @ts-check
/**
 * Builds every derived brand file from `assets/brand/cairn-mark.svg` (itself fitted from Ramin's artwork):
 *
 *   node assets/brand/scripts/build-brand.mjs [--sheet <dir>]
 *
 *  - apps/desktop/build/icon.ico — the Windows icon (exe, installer, shortcuts): the mark in #fafafa on the dark
 *    rounded tile of source/icon.png, at 16, 24, 32, 48, 64, 128 and 256 px. 256 is stored as PNG, the rest as
 *    32-bit bitmaps (what every Windows shell reads).
 *  - apps/desktop/src/renderer/src/brand/mark-geometry.ts — the four paths for the app's <CairnMark>.
 *
 * The stones are never just scaled down: the artwork's narrowest gaps between stones fall under a pixel at every icon
 * size, even 128, and the stack would read as one blob. At 16–64 px each stone is fitted into whole pixel rows with
 * at least one fully clear row between neighbours (rows set by hand in HINTS, checked by eye); at 128 and 256 px each
 * stone keeps its true shape, pulled in by under a pixel. tests/brand.test.ts counts four separate shapes per size.
 * With --sheet it also writes a contact sheet of every size on a light and a dark taskbar colour.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodePng } from "./png.mjs";
import { coverage, flatten, parsePath } from "./raster.mjs";

const BRAND = join(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = join(BRAND, "..", "..");
const SVG = readFileSync(join(BRAND, "cairn-mark.svg"), "utf8");
const viewBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(SVG);
if (!viewBox) throw new Error("cairn-mark.svg has no viewBox.");
const VB_W = Number(viewBox[1]);
const VB_H = Number(viewBox[2]);
const PATHS = [...SVG.matchAll(/data-stone="(\w+)" d="([^"]+)"/g)].map((m) => ({ name: m[1] ?? "", d: m[2] ?? "" }));
if (PATHS.length !== 4) throw new Error("cairn-mark.svg must hold four stones.");
const OUTLINES = PATHS.map((p) => parsePath(p.d));

/** Colours and proportions measured from source/icon.png (tile 7,7,9 → the prompt's #09090b; stones 249 → #fafafa). */
const TILE = [9, 9, 11];
const STONE = [250, 250, 250];

/**
 * Per size: the tile's inset from the cell, its corner radius, the mark's height, and — for hinted sizes — the
 * whole rows given to each stone (top → base) and the clear rows between them. The large sizes keep the true shapes,
 * each pulled in by `stoneInset` px: the artwork's narrowest gaps fall under a pixel even at 128 px.
 * @type {Record<number, { inset: number, radius: number, mark: number, rows?: number[], gap?: number, stoneInset?: number }>}
 */
const HINTS = {
  16: { inset: 0, radius: 3, mark: 12, rows: [2, 2, 2, 3], gap: 1 },
  24: { inset: 0, radius: 5, mark: 17, rows: [3, 3, 3, 5], gap: 1 },
  32: { inset: 1, radius: 6, mark: 21, rows: [3, 4, 4, 7], gap: 1 },
  48: { inset: 2, radius: 9, mark: 30, rows: [4, 6, 6, 8], gap: 2 },
  64: { inset: 4, radius: 11, mark: 34, rows: [5, 6, 7, 10], gap: 2 },
  128: { inset: 8, radius: 22, mark: 62, stoneInset: 0.6 },
  256: { inset: 16, radius: 45, mark: 123, stoneInset: 0.9 },
};
const SIZES = [16, 24, 32, 48, 64, 128, 256];

/** Each stone's vertical extent in SVG units, from its flattened outline. */
const EXTENT = OUTLINES.map((o) => {
  const ys = flatten(o, (p) => p).map((p) => p[1]);
  return [Math.min(...ys), Math.max(...ys)];
});

/**
 * Moves every point of a closed, convex-ish outline inward along its normal by `d` px (an offset curve), so a stone
 * keeps its shape but stands a little apart from its neighbours.
 * @param {Array<[number, number]>} poly
 * @param {number} d
 * @returns {Array<[number, number]>}
 */
function insetPolygon(poly, d) {
  if (d === 0) return poly;
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = /** @type {[number, number]} */ (poly[i]);
    const [x1, y1] = /** @type {[number, number]} */ (poly[(i + 1) % poly.length]);
    area += x0 * y1 - x1 * y0;
  }
  const sign = area > 0 ? 1 : -1;
  return poly.map((p, i) => {
    const [ax, ay] = /** @type {[number, number]} */ (poly[(i - 1 + poly.length) % poly.length]);
    const [bx, by] = /** @type {[number, number]} */ (poly[(i + 1) % poly.length]);
    const tx = bx - ax;
    const ty = by - ay;
    const len = Math.hypot(tx, ty) || 1;
    // The inward normal of a counter-clockwise (positive area, y down) outline.
    return /** @type {[number, number]} */ ([p[0] - (sign * ty * d) / len, p[1] + (sign * tx * d) / len]);
  });
}

/** A rounded rectangle as a polygon. */
function roundedRect(/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ r) {
  /** @type {Array<[number, number]>} */
  const pts = [];
  const corners = [
    [x + w - r, y + r, -Math.PI / 2],
    [x + w - r, y + h - r, 0],
    [x + r, y + h - r, Math.PI / 2],
    [x + r, y + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let k = 0; k <= 16; k++) {
      const a = (a0 ?? 0) + (k / 16) * (Math.PI / 2);
      pts.push([(cx ?? 0) + r * Math.cos(a), (cy ?? 0) + r * Math.sin(a)]);
    }
  }
  return pts;
}

/** RGBA pixels of the icon at one size. */
function renderIcon(/** @type {number} */ size) {
  const spec = HINTS[size];
  if (!spec) throw new Error(`No spec for ${size}`);
  const tileSize = size - 2 * spec.inset;
  const tile = coverage(size, size, [roundedRect(spec.inset, spec.inset, tileSize, tileSize, spec.radius)]);
  const sx = spec.mark / VB_H;
  const markW = VB_W * sx;
  const ox = Math.round((size - markW) / 2 * 2) / 2;
  const oy = Math.round((size - spec.mark) / 2);
  /** @type {Array<Array<[number, number]>>} */
  const polys = [];
  if (spec.rows && spec.gap !== undefined) {
    const total = spec.rows.reduce((a, b) => a + b, 0) + spec.gap * 3;
    if (total !== spec.mark) throw new Error(`Hint rows for ${size} add up to ${total}, not ${spec.mark}.`);
    let top = oy;
    OUTLINES.forEach((o, i) => {
      const [y0, y1] = /** @type {[number, number]} */ (EXTENT[i]);
      const rows = spec.rows?.[i] ?? 1;
      const t = top;
      polys.push(flatten(o, ([x, y]) => [ox + x * sx, t + ((y - y0) / (y1 - y0)) * rows]));
      top += rows + (spec.gap ?? 0);
    });
  } else {
    // True shapes, each pulled in along its normals by `inset` px so neighbours never touch (D-P2b-03).
    for (const o of OUTLINES) polys.push(insetPolygon(flatten(o, ([x, y]) => [ox + x * sx, oy + y * sx]), spec.stoneInset ?? 0));
  }
  const mark = coverage(size, size, polys);
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const a = tile[i] ?? 0;
    const m = Math.min(a, mark[i] ?? 0) / (a || 1);
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = Math.round((TILE[c] ?? 0) * (1 - m) + (STONE[c] ?? 0) * m);
    rgba[i * 4 + 3] = Math.round(a * 255);
  }
  return rgba;
}

/** One ICO image as a 32-bit bottom-up bitmap with its AND mask. */
function bitmapEntry(/** @type {number} */ size, /** @type {Uint8Array} */ rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const maskStride = Math.ceil(size / 32) * 4;
  header.writeUInt32LE(size * size * 4 + maskStride * size, 20);
  const pixels = Buffer.alloc(size * size * 4);
  const mask = Buffer.alloc(maskStride * size);
  for (let y = 0; y < size; y++) {
    const src = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const s = (src * size + x) * 4;
      const d = (y * size + x) * 4;
      pixels[d] = rgba[s + 2] ?? 0;
      pixels[d + 1] = rgba[s + 1] ?? 0;
      pixels[d + 2] = rgba[s] ?? 0;
      pixels[d + 3] = rgba[s + 3] ?? 0;
      if ((rgba[s + 3] ?? 0) === 0) mask[y * maskStride + (x >> 3)] = (mask[y * maskStride + (x >> 3)] ?? 0) | (0x80 >> (x & 7));
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

const images = SIZES.map((size) => ({ size, rgba: renderIcon(size) }));
const blobs = images.map(({ size, rgba }) => (size === 256 ? encodePng(size, size, rgba) : bitmapEntry(size, rgba)));
const dir = Buffer.alloc(6 + 16 * images.length);
dir.writeUInt16LE(0, 0);
dir.writeUInt16LE(1, 2);
dir.writeUInt16LE(images.length, 4);
let offset = dir.length;
images.forEach(({ size }, i) => {
  const e = 6 + 16 * i;
  dir[e] = size === 256 ? 0 : size;
  dir[e + 1] = size === 256 ? 0 : size;
  dir.writeUInt16LE(1, e + 4);
  dir.writeUInt16LE(32, e + 6);
  dir.writeUInt32LE(blobs[i]?.length ?? 0, e + 8);
  dir.writeUInt32LE(offset, e + 12);
  offset += blobs[i]?.length ?? 0;
});
const icoPath = join(ROOT, "apps", "desktop", "build", "icon.ico");
mkdirSync(dirname(icoPath), { recursive: true });
writeFileSync(icoPath, Buffer.concat([dir, ...blobs]));
console.log(`wrote ${icoPath} (${offset} B): ${SIZES.join(", ")} px`);

/**
 * Geometry for the app's smaller marks: the same idea as the icon's hinting, in SVG units. Each stone is mapped into
 * its own band of the 100-unit height with `gap` units clear between bands, keeping its width and shape (an affine map
 * on every point, so the Béziers stay exact). The true gaps are about one unit, under a pixel below ~100 px tall.
 *   SMALL  (under 40 px, e.g. the 17 px wordmark): 7 units, about 1.2 px at 17 px.
 *   MEDIUM (40 to 119 px, e.g. the 56 px empty state): 2.5 units, 1.2 px at 48 px.
 */
const SMALL_GAP = 7;
const MEDIUM_GAP = 2.5;
const naturalHeights = EXTENT.map(([y0, y1]) => (y1 ?? 0) - (y0 ?? 0));
const naturalSum = naturalHeights.reduce((a, b) => a + b, 0);
function banded(/** @type {number} */ gap) {
  let bandTop = 0;
  return PATHS.map((p, i) => {
    const [y0, y1] = /** @type {[number, number]} */ (EXTENT[i]);
    const band = ((naturalHeights[i] ?? 0) / naturalSum) * (VB_H - 3 * gap);
    const top = bandTop;
    bandTop += band + gap;
    let k = 0;
    const d = p.d.replace(/-?\d*\.?\d+/g, (n) => {
      const v = Number(n);
      const isY = k++ % 2 === 1;
      return isY ? (Math.round((top + ((v - y0) / (y1 - y0)) * band) * 100) / 100).toString() : n;
    });
    return { name: p.name, d };
  });
}
const SMALL_PATHS = banded(SMALL_GAP);
const MEDIUM_PATHS = banded(MEDIUM_GAP);

const geometryPath = join(ROOT, "apps", "desktop", "src", "renderer", "src", "brand", "mark-geometry.ts");
mkdirSync(dirname(geometryPath), { recursive: true });
writeFileSync(
  geometryPath,
  `// Generated by assets/brand/scripts/build-brand.mjs from assets/brand/cairn-mark.svg. Do not edit by hand.
// tests/brand.test.ts checks this file still equals the SVG.

/** The mark's viewBox: ${VB_W} × ${VB_H} units, the stack 100 units tall. */
export const MARK_VIEWBOX = { width: ${VB_W}, height: ${VB_H} } as const;

/** The four stones, top to bottom. */
export const MARK_STONES = [
${PATHS.map((p) => `  { name: "${p.name}", d: "${p.d}" },`).join("\n")}
] as const;

/**
 * The same stones for marks under 40 px tall: each in its own band with ${SMALL_GAP} units clear between them, because the
 * true gaps fall under a pixel at those sizes and the stack would read as one shape.
 */
export const MARK_STONES_SMALL = [
${SMALL_PATHS.map((p) => `  { name: "${p.name}", d: "${p.d}" },`).join("\n")}
] as const;

/** The same stones for marks 40 to 119 px tall, with ${MEDIUM_GAP} units clear between them. */
export const MARK_STONES_MEDIUM = [
${MEDIUM_PATHS.map((p) => `  { name: "${p.name}", d: "${p.d}" },`).join("\n")}
] as const;
`,
);
console.log(`wrote ${geometryPath}`);

const sheetIdx = process.argv.indexOf("--sheet");
if (sheetIdx > 0) {
  const out = process.argv[sheetIdx + 1] ?? ".";
  mkdirSync(out, { recursive: true });
  // Two taskbar colours (Windows 11 light and dark), each with every size at 1:1 and the small ones also magnified (×8, 48 px ×5).
  const BG = { light: [243, 243, 243], dark: [32, 32, 32] };
  const zoomFor = (/** @type {number} */ s) => Math.min(8, Math.floor(256 / s));
  const W = 16 + SIZES.reduce((a, s) => a + s + 16, 0) + [16, 24, 32, 48].reduce((a, s) => a + s * zoomFor(s) + 16, 0);
  const rowH = 256 + 32;
  const H = rowH * 2;
  const sheet = new Uint8Array(W * H * 4);
  Object.values(BG).forEach((bg, row) => {
    for (let y = row * rowH; y < (row + 1) * rowH; y++) {
      for (let x = 0; x < W; x++) {
        for (let c = 0; c < 3; c++) sheet[(y * W + x) * 4 + c] = bg[c] ?? 0;
        sheet[(y * W + x) * 4 + 3] = 255;
      }
    }
    let x0 = 16;
    const put = (/** @type {number} */ size, /** @type {number} */ zoom) => {
      const img = images.find((i) => i.size === size)?.rgba;
      if (!img) return;
      const y0 = row * rowH + 16 + Math.round((256 - size * zoom) / 2);
      for (let y = 0; y < size * zoom; y++) {
        for (let x = 0; x < size * zoom; x++) {
          const s = (Math.floor(y / zoom) * size + Math.floor(x / zoom)) * 4;
          const a = (img[s + 3] ?? 0) / 255;
          const d = ((y0 + y) * W + x0 + x) * 4;
          for (let c = 0; c < 3; c++) sheet[d + c] = Math.round((img[s + c] ?? 0) * a + (bg[c] ?? 0) * (1 - a));
        }
      }
      x0 += size * zoom + 16;
    };
    for (const s of SIZES) put(s, 1);
    for (const s of [16, 24, 32, 48]) put(s, zoomFor(s));
  });
  writeFileSync(join(out, "icon-sheet.png"), encodePng(W, H, sheet));
  console.log(`wrote ${join(out, "icon-sheet.png")}`);
}
