// @ts-check
/**
 * Redraws the cairn mark from Ramin's `source/logo_light.png` (the one source of truth) as four clean closed paths.
 *
 *   node assets/brand/scripts/fit-mark.mjs [--report <dir>]
 *
 * Method (our own, no tracer): threshold the artwork, separate the four stones (connected components), measure each
 * stone's edge at sub-pixel precision along 1,440 rays from its centroid, smooth that radius curve with a low-order
 * Fourier series (the artwork's edge noise is high-frequency; a pebble's shape is not), and write each outline as
 * cubic Béziers whose handles come from the series' exact derivative. Writes `assets/brand/cairn-mark.svg`.
 * With --report it also renders the SVG over the PNG at the same size and writes the measured difference and an
 * overlay image (red = only in the SVG, blue = only in the PNG, dark = both).
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodePng, encodePng } from "./png.mjs";
import { coverage, flatten, parsePath } from "./raster.mjs";

const BRAND = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = join(BRAND, "source", "logo_light.png");
const OUT_SVG = join(BRAND, "cairn-mark.svg");
const RAYS = 1440;
/** Harmonics kept per stone, and Bézier segments per stone: the smallest pair whose fit is within edge noise. */
const HARMONICS = Number(process.env["MARK_HARMONICS"] ?? 18);
const SEGMENTS = Number(process.env["MARK_SEGMENTS"] ?? 20);
/** The SVG's units: the mark is 100 units tall, coordinates to two decimals. */
const UNITS = 100;

const reportIdx = process.argv.indexOf("--report");
const reportDir = reportIdx > 0 ? process.argv[reportIdx + 1] : undefined;

const img = decodePng(readFileSync(SOURCE));
const { width: W, height: H } = img;

// Coverage from luminance: paper is 1.0 white, the ink is the darkest level present (measured, not assumed).
const lum = new Float32Array(W * H);
for (let i = 0; i < W * H; i++) {
  lum[i] = 0.2126 * (img.data[i * 4] ?? 0) + 0.7152 * (img.data[i * 4 + 1] ?? 0) + 0.0722 * (img.data[i * 4 + 2] ?? 0);
}
const sorted = Float32Array.from(lum).sort();
const ink = sorted[Math.floor(sorted.length * 0.01)] ?? 0;
const paper = sorted[Math.floor(sorted.length * 0.6)] ?? 255;
const cov = new Float32Array(W * H);
for (let i = 0; i < W * H; i++) cov[i] = Math.min(1, Math.max(0, ((paper - (lum[i] ?? 0)) / (paper - ink))));

/** Bilinear coverage at a sub-pixel point (pixel centres at +0.5). */
function at(/** @type {number} */ x, /** @type {number} */ y) {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const g = (/** @type {number} */ xx, /** @type {number} */ yy) =>
    xx < 0 || yy < 0 || xx >= W || yy >= H ? 0 : (cov[yy * W + xx] ?? 0);
  return (g(x0, y0) * (1 - tx) + g(x0 + 1, y0) * tx) * (1 - ty) + (g(x0, y0 + 1) * (1 - tx) + g(x0 + 1, y0 + 1) * tx) * ty;
}

// ─── The four stones ─────────────────────────────────────────────────────────────────────────────────────────
const label = new Int32Array(W * H).fill(-1);
/** @type {Array<{ n: number, sx: number, sy: number, sw: number, minY: number, maxY: number, minX: number, maxX: number }>} */
const comps = [];
for (let start = 0; start < W * H; start++) {
  if (label[start] !== -1 || (cov[start] ?? 0) < 0.5) continue;
  const c = { n: 0, sx: 0, sy: 0, sw: 0, minY: H, maxY: 0, minX: W, maxX: 0 };
  const id = comps.length;
  const stack = [start];
  label[start] = id;
  while (stack.length) {
    const p = /** @type {number} */ (stack.pop());
    const x = p % W;
    const y = (p - x) / W;
    const w = cov[p] ?? 0;
    c.n++;
    c.sw += w;
    c.sx += w * (x + 0.5);
    c.sy += w * (y + 0.5);
    c.minY = Math.min(c.minY, y);
    c.maxY = Math.max(c.maxY, y);
    c.minX = Math.min(c.minX, x);
    c.maxX = Math.max(c.maxX, x);
    for (const q of [p - 1, p + 1, p - W, p + W]) {
      if (q < 0 || q >= W * H || label[q] !== -1 || (cov[q] ?? 0) < 0.5) continue;
      if (Math.abs((q % W) - x) > 1) continue;
      label[q] = id;
      stack.push(q);
    }
  }
  comps.push(c);
}
const stones = comps.sort((a, b) => b.n - a.n).slice(0, 4).sort((a, b) => a.sy / a.sw - b.sy / b.sw);
const stray = comps.slice(4).reduce((s, c) => s + c.n, 0);
if (stones.length !== 4) throw new Error(`Expected four stones, found ${stones.length}.`);

// ─── Edge radius per ray, sub-pixel ──────────────────────────────────────────────────────────────────────────
/**
 * @param {{ sx: number, sy: number, sw: number }} s
 * @returns {{ cx: number, cy: number, r: Float64Array, multi: number }}
 */
function measure(s) {
  const cx = s.sx / s.sw;
  const cy = s.sy / s.sw;
  const r = new Float64Array(RAYS);
  let multi = 0;
  for (let k = 0; k < RAYS; k++) {
    const th = (2 * Math.PI * k) / RAYS;
    const dx = Math.cos(th);
    const dy = Math.sin(th);
    let prev = at(cx, cy);
    let crossings = 0;
    for (let t = 0.25; t < 400; t += 0.25) {
      const v = at(cx + dx * t, cy + dy * t);
      if (prev >= 0.5 && v < 0.5) {
        crossings++;
        if (crossings === 1) r[k] = t - 0.25 + (0.25 * (prev - 0.5)) / (prev - v);
      }
      if (v < 0.02 && t > (r[k] ?? 0) + 6 && crossings > 0) break;
      prev = v;
    }
    if (crossings !== 1) multi++;
  }
  return { cx, cy, r, multi };
}

/** Low-pass Fourier series of r(θ): [a0, a1, b1, a2, b2, …]. */
function fourier(/** @type {Float64Array} */ r, /** @type {number} */ K) {
  const coef = [0];
  for (let k = 0; k < RAYS; k++) coef[0] = (coef[0] ?? 0) + (r[k] ?? 0) / RAYS;
  for (let h = 1; h <= K; h++) {
    let a = 0;
    let b = 0;
    for (let k = 0; k < RAYS; k++) {
      const th = (2 * Math.PI * k) / RAYS;
      a += ((r[k] ?? 0) * Math.cos(h * th) * 2) / RAYS;
      b += ((r[k] ?? 0) * Math.sin(h * th) * 2) / RAYS;
    }
    coef.push(a, b);
  }
  return coef;
}
function radius(/** @type {number[]} */ c, /** @type {number} */ th) {
  let v = c[0] ?? 0;
  let d = 0;
  for (let h = 1; 2 * h <= c.length - 1; h++) {
    const a = c[2 * h - 1] ?? 0;
    const b = c[2 * h] ?? 0;
    v += a * Math.cos(h * th) + b * Math.sin(h * th);
    d += h * (-a * Math.sin(h * th) + b * Math.cos(h * th));
  }
  return [v, d];
}

// Map from source pixels to SVG units: the mark's ink box, 100 units tall.
const fits = stones.map((s) => ({ ...measure(s), s }));
const top = Math.min(...stones.map((s) => s.minY));
const bottom = Math.max(...stones.map((s) => s.maxY + 1));
const left = Math.min(...stones.map((s) => s.minX));
const right = Math.max(...stones.map((s) => s.maxX + 1));
const scale = UNITS / (bottom - top);
const viewW = Math.round((right - left) * scale * 100) / 100;
const toUnits = (/** @type {number} */ x, /** @type {number} */ y) => [(x - left) * scale, (y - top) * scale];
const f2 = (/** @type {number} */ n) => (Math.round(n * 100) / 100).toString();

const paths = fits.map(({ cx, cy, r }) => {
  const c = fourier(r, HARMONICS);
  const h = (2 * Math.PI) / SEGMENTS;
  // Start at the leftmost point region (θ = π) so each path starts at a stable place.
  const pts = [];
  for (let k = 0; k <= SEGMENTS; k++) {
    const th = Math.PI + k * h;
    const [rv, dr] = radius(c, th);
    const x = cx + rv * Math.cos(th);
    const y = cy + rv * Math.sin(th);
    const dx = dr * Math.cos(th) - rv * Math.sin(th);
    const dy = dr * Math.sin(th) + rv * Math.cos(th);
    pts.push({ x, y, dx, dy });
  }
  let d = "";
  const p0 = /** @type {{x:number,y:number}} */ (pts[0]);
  const [mx, my] = toUnits(p0.x, p0.y);
  d += `M${f2(mx ?? 0)} ${f2(my ?? 0)}`;
  for (let k = 0; k < SEGMENTS; k++) {
    const a = /** @type {{x:number,y:number,dx:number,dy:number}} */ (pts[k]);
    const b = /** @type {{x:number,y:number,dx:number,dy:number}} */ (pts[k + 1]);
    const c1 = toUnits(a.x + (a.dx * h) / 3, a.y + (a.dy * h) / 3);
    const c2 = toUnits(b.x - (b.dx * h) / 3, b.y - (b.dy * h) / 3);
    const e = toUnits(b.x, b.y);
    d += `C${c1.map((n) => f2(n ?? 0)).join(" ")} ${c2.map((n) => f2(n ?? 0)).join(" ")} ${e.map((n) => f2(n ?? 0)).join(" ")}`;
  }
  return `${d}Z`;
});

const names = ["top", "upper", "lower", "base"];
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewW} ${UNITS}" fill="currentColor">
  <!-- The cairn mark of Cairn Code: four stones, top to bottom. Generated from source/logo_light.png by
       scripts/fit-mark.mjs; every other brand file is generated from this one. Do not edit by hand. -->
${paths.map((d, i) => `  <path data-stone="${names[i]}" d="${d}"/>`).join("\n")}
</svg>
`;
writeFileSync(OUT_SVG, svg);
console.log(`wrote ${OUT_SVG}: viewBox 0 0 ${viewW} ${UNITS}, ${HARMONICS} harmonics, ${SEGMENTS} segments per stone`);
console.log(`source ${W}×${H}, ink ${ink.toFixed(1)}, paper ${paper.toFixed(1)}; ink box x ${left}–${right}, y ${top}–${bottom}; stray specks ${stray} px`);
fits.forEach((f, i) => console.log(`  ${names[i]}: centroid (${f.cx.toFixed(1)}, ${f.cy.toFixed(1)}), rays that ran on into a neighbouring stone (its first edge is used): ${f.multi}`));

if (reportDir) {
  mkdirSync(reportDir, { recursive: true });
  // Render the SVG's own paths back at the source size, from the written file (not from memory).
  const written = readFileSync(OUT_SVG, "utf8");
  const ds = [...written.matchAll(/ d="([^"]+)"/g)].map((m) => m[1] ?? "");
  const back = (/** @type {[number, number]} */ p) => /** @type {[number, number]} */ ([p[0] / scale + left, p[1] / scale + top]);
  const svgCov = coverage(W, H, ds.map((d) => flatten(parsePath(d), back)));
  let sumAbs = 0;
  let inter = 0;
  let union = 0;
  let over = 0;
  let under = 0;
  let inkArea = 0;
  for (let i = 0; i < W * H; i++) {
    const a = cov[i] ?? 0;
    const b = svgCov[i] ?? 0;
    sumAbs += Math.abs(a - b);
    inkArea += a;
    if (a >= 0.5 || b >= 0.5) union++;
    if (a >= 0.5 && b >= 0.5) inter++;
    if (b - a > 0.5) over++;
    if (a - b > 0.5) under++;
  }
  // Edge distance: fitted radius vs measured radius on every ray (source pixels).
  let maxDev = 0;
  let sumDev = 0;
  for (const f of fits) {
    const c = fourier(f.r, HARMONICS);
    for (let k = 0; k < RAYS; k++) {
      const dev = Math.abs((radius(c, (2 * Math.PI * k) / RAYS)[0] ?? 0) - (f.r[k] ?? 0));
      maxDev = Math.max(maxDev, dev);
      sumDev += dev;
    }
  }
  const report = {
    source: "assets/brand/source/logo_light.png",
    size: `${W}x${H}`,
    meanAbsCoverageDiff: Number((sumAbs / (W * H)).toFixed(6)),
    diffAsShareOfInk: Number((sumAbs / inkArea).toFixed(5)),
    iou: Number((inter / union).toFixed(5)),
    pixelsOnlyInSvg: over,
    pixelsOnlyInPng: under,
    edgeDeviationPx: { mean: Number((sumDev / (4 * RAYS)).toFixed(3)), max: Number(maxDev.toFixed(3)) },
    raysRunningIntoANeighbour: fits.map((f) => f.multi),
  };
  writeFileSync(join(reportDir, "mark-fit.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
  // Overlay: dark where both cover, red where only the SVG does, blue where only the PNG does.
  const rgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const a = cov[i] ?? 0;
    const b = svgCov[i] ?? 0;
    const both = Math.min(a, b);
    const onlySvg = Math.max(0, b - a);
    const onlyPng = Math.max(0, a - b);
    const mix = (/** @type {number} */ base, /** @type {number} */ d, /** @type {number} */ r, /** @type {number} */ bl) =>
      Math.round(base * (1 - both - onlySvg - onlyPng) + d * both + r * onlySvg + bl * onlyPng);
    rgba[i * 4] = mix(255, 40, 230, 30);
    rgba[i * 4 + 1] = mix(255, 40, 20, 90);
    rgba[i * 4 + 2] = mix(255, 40, 20, 240);
    rgba[i * 4 + 3] = 255;
  }
  writeFileSync(join(reportDir, "mark-overlay.png"), encodePng(W, H, rgba));
  // The difference alone, amplified ×4 so a sub-pixel edge shift is visible at all.
  const diff = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const d = Math.min(1, Math.abs((cov[i] ?? 0) - (svgCov[i] ?? 0)) * 4);
    diff[i * 4] = diff[i * 4 + 1] = diff[i * 4 + 2] = Math.round(255 * (1 - d));
    diff[i * 4 + 3] = 255;
  }
  writeFileSync(join(reportDir, "mark-diff-x4.png"), encodePng(W, H, diff));
}
