/**
 * The brand files stay generated from one source (assets/brand/README.md): the app's mark geometry equals the SVG,
 * the Windows icon holds every size, and at the small sizes the four stones are four separate shapes.
 */
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MARK_STONES, MARK_STONES_MEDIUM, MARK_STONES_SMALL, MARK_VIEWBOX } from "../apps/desktop/src/renderer/src/brand/mark-geometry.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SVG = readFileSync(join(ROOT, "assets/brand/cairn-mark.svg"), "utf8");
const ICO = readFileSync(join(ROOT, "apps/desktop/build/icon.ico"));

interface IconImage {
  size: number;
  png: boolean;
  /** RGBA, top-down, for the bitmap entries. */
  rgba?: Uint8Array;
}

function readIco(buf: Buffer): IconImage[] {
  expect(buf.readUInt16LE(0)).toBe(0);
  expect(buf.readUInt16LE(2)).toBe(1);
  const count = buf.readUInt16LE(4);
  const out: IconImage[] = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + 16 * i;
    const size = buf[e] === 0 ? 256 : (buf[e] ?? 0);
    const length = buf.readUInt32LE(e + 8);
    const offset = buf.readUInt32LE(e + 12);
    const blob = buf.subarray(offset, offset + length);
    if (blob.subarray(1, 4).toString("latin1") === "PNG") {
      out.push({ size, png: true, rgba: readOwnPng(blob, size) });
      continue;
    }
    expect(blob.readUInt32LE(0)).toBe(40);
    expect(blob.readInt32LE(4)).toBe(size);
    expect(blob.readInt32LE(8)).toBe(size * 2);
    expect(blob.readUInt16LE(14)).toBe(32);
    const rgba = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const s = 40 + ((size - 1 - y) * size + x) * 4;
        const d = (y * size + x) * 4;
        rgba[d] = blob[s + 2] ?? 0;
        rgba[d + 1] = blob[s + 1] ?? 0;
        rgba[d + 2] = blob[s] ?? 0;
        rgba[d + 3] = blob[s + 3] ?? 0;
      }
    }
    out.push({ size, png: false, rgba });
  }
  return out;
}

/** Our own encoder's PNG (assets/brand/scripts/png.mjs): RGBA, one IDAT, filter 0 on every row. */
function readOwnPng(png: Buffer, size: number): Uint8Array {
  const idat = png.indexOf("IDAT", 8, "latin1");
  const raw = inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
  const rgba = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    expect(raw[y * (size * 4 + 1)]).toBe(0);
    rgba.set(raw.subarray(y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1)), y * size * 4);
  }
  return rgba;
}

/** Light stones on the dark tile, counted as 4-connected regions of pixels brighter than mid-grey. */
function countStones(size: number, rgba: Uint8Array): number {
  const bright = (i: number) => (rgba[i * 4] ?? 0) > 128 && (rgba[i * 4 + 3] ?? 0) > 128;
  const seen = new Uint8Array(size * size);
  let regions = 0;
  for (let i = 0; i < size * size; i++) {
    if (seen[i] || !bright(i)) continue;
    regions++;
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const p = stack.pop() ?? 0;
      const x = p % size;
      for (const q of [p - size, p + size, x > 0 ? p - 1 : -1, x < size - 1 ? p + 1 : -1]) {
        if (q < 0 || q >= size * size || seen[q] || !bright(q)) continue;
        seen[q] = 1;
        stack.push(q);
      }
    }
  }
  return regions;
}

describe("brand files", () => {
  it("the app's mark geometry is exactly the SVG's four stones", () => {
    const paths = [...SVG.matchAll(/data-stone="(\w+)" d="([^"]+)"/g)].map((m) => ({ name: m[1], d: m[2] }));
    expect(paths).toEqual(MARK_STONES.map((s) => ({ name: s.name, d: s.d })));
    expect(SVG).toContain(`viewBox="0 0 ${MARK_VIEWBOX.width} ${MARK_VIEWBOX.height}"`);
    // Four closed paths, no stroke, coloured by the text around them.
    expect(paths).toHaveLength(4);
    expect(SVG).toContain('fill="currentColor"');
    expect(SVG).not.toMatch(/stroke/);
    for (const p of paths) expect(p.d).toMatch(/^M[^MZ]+Z$/);
  });

  it.each([
    ["small", MARK_STONES_SMALL, 5],
    ["medium", MARK_STONES_MEDIUM, 2],
  ] as const)("the %s geometry keeps every stone in its own band, clear of its neighbours", (_name, stones, minGap) => {
    const bands = stones.map((s) => {
      const ys = (s.d.match(/-?d*.?d+/g) ?? []).map(Number).filter((_, i) => i % 2 === 1);
      return [Math.min(...ys), Math.max(...ys)] as const;
    });
    expect(stones.map((s) => s.name)).toEqual(MARK_STONES.map((s) => s.name));
    // Control points bound each curve, so a clear gap between control-point ranges is a clear gap between stones.
    for (let i = 1; i < bands.length; i++) expect((bands[i]?.[0] ?? 0) - (bands[i - 1]?.[1] ?? 0)).toBeGreaterThan(minGap);
  });

  it("the Windows icon holds 16, 24, 32, 48, 64, 128 and 256 px, the largest as PNG", () => {
    const images = readIco(ICO);
    expect(images.map((i) => i.size)).toEqual([16, 24, 32, 48, 64, 128, 256]);
    expect(images.find((i) => i.size === 256)?.png).toBe(true);
  });

  it.each([16, 24, 32, 48, 64, 128, 256])("at %i px the four stones stay four separate shapes", (size) => {
    const image = readIco(ICO).find((i) => i.size === size);
    expect(image?.rgba).toBeDefined();
    expect(countStones(size, image?.rgba ?? new Uint8Array())).toBe(4);
  });
});
