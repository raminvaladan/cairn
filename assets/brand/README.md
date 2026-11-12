# Cairn Code — brand files

## Source artwork (`source/`)

Made by **Ramin** (UpFork) for Cairn Code, delivered 2026-11-12, kept here unchanged:

| File | What |
|---|---|
| `source/logo_light.png` | The mark, near-black on white, 1264 × 1264. **The one source of truth** |
| `source/logo_dark.png` | The mark, off-white on near-black. Reference only |
| `source/icon.png` | The mark on a dark rounded tile. Reference only: the tile's colour and proportions were measured from it |

The three images were generated separately and their outlines differ slightly, so only `logo_light.png` is used
for geometry.

## Derived files — generated, never edited by hand

| File | Made by | From |
|---|---|---|
| `cairn-mark.svg` | `scripts/fit-mark.mjs` | `source/logo_light.png` |
| `apps/desktop/build/icon.ico` (16–256 px) | `scripts/build-brand.mjs` | `cairn-mark.svg` |
| `apps/desktop/src/renderer/src/brand/mark-geometry.ts` | `scripts/build-brand.mjs` | `cairn-mark.svg` |

```bash
node assets/brand/scripts/fit-mark.mjs --report artifacts/brand     # SVG + measured difference and overlay
node assets/brand/scripts/build-brand.mjs --sheet artifacts/brand   # icon, app geometry, icon contact sheet
```

`cairn-mark.svg` is four closed paths with no stroke, filled with `currentColor`, so it takes the foreground of
whatever holds it. The scripts are our own (a PNG reader on `node:zlib`, a scanline rasteriser, a Fourier fit of each
stone's edge); no tracing tool or image library is involved. `tests/brand.test.ts` checks the app's geometry still
equals the SVG and that the icon holds every size.

The icon's 16, 24, 32, 48 and 64 px images are hinted: each stone is fitted into whole pixel rows with at least one
clear row between stones (the rows are in `HINTS` in `build-brand.mjs`), because at those sizes the true gaps are
under a pixel and the stack would blur into one shape. 128 and 256 px use the true geometry.

Nothing else is a brand element: no tagline, no accent colour, no second mark. The wordmark is the mark followed by
the words "Cairn Code" set in Geist, drawn by the app (`brand/Wordmark`), not an image.
