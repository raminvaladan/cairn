/**
 * Builds main, the core's utility-process entry, preload and renderer into `out/`.
 *
 * Everything is bundled (externalizeDeps: false): the packaged app carries no node_modules, so what ships is exactly
 * what these bundles hold. The core is a second main-process input built from `packages/core` by path; desktop never
 * imports it (brief §3.1, enforced by lint), it only starts the built file as a process.
 */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import type { Plugin } from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
/** Workspace packages resolve to their TypeScript source (the `source` export condition), so no prebuild is needed. */
const conditions = ["cairn-source", "node", "import", "module", "default"];

/** The same policy main sends as a header, also as a meta tag in the built page: if one is ever lost, the other holds. */
const CSP_META =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; " +
  "media-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; manifest-src 'none'; base-uri 'none'; form-action 'none'";

function cspMeta(): Plugin {
  return {
    name: "cairn-csp-meta",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP_META }, injectTo: "head-prepend" },
    ],
  };
}

/** Record actual bundle inputs for the distribution inventory, including assets imported by their package. */
function distributionInputs(root = here): Plugin {
  return {
    name: "cairn-distribution-inputs",
    apply: "build",
    generateBundle(_options, bundle) {
      const inputs = new Set<string>();
      for (const output of Object.values(bundle)) {
        const ids = output.type === "chunk" ? Object.keys(output.modules) : output.originalFileNames;
        for (const id of ids) {
          if (!id.startsWith("\0") && id.includes("/node_modules/")) inputs.add(resolve(root, id));
        }
      }
      this.emitFile({ type: "asset", fileName: ".distribution-inputs.json", source: JSON.stringify([...inputs].sort()) });
    },
  };
}

export default defineConfig({
  main: {
    plugins: [distributionInputs()],
    // Main and preload build as Vite's SSR environment, where the top-level `resolve.conditions` does not apply: without
    // `ssr.resolve`, workspace packages resolved to their `dist/` and a stale one was bundled (LESSONS P4.5).
    resolve: { conditions },
    ssr: { resolve: { conditions, externalConditions: conditions } },
    build: {
      externalizeDeps: false,
      outDir: "out/main",
      sourcemap: false,
      rolldownOptions: {
        input: {
          index: resolve(here, "src/main/index.ts"),
          core: resolve(here, "../../packages/core/src/entry.ts"),
          // M2: the project indexer's worker thread (it alone loads the TypeScript compiler), started by the core when it
          // indexes and ended after its last job (D-M2-03).
          indexer: resolve(here, "../../packages/core/src/knowing/worker.ts"),
        },
      },
    },
  },
  preload: {
    plugins: [distributionInputs()],
    resolve: { conditions },
    ssr: { resolve: { conditions, externalConditions: conditions } },
    build: {
      externalizeDeps: false,
      outDir: "out/preload",
      sourcemap: false,
      rolldownOptions: {
        input: { index: resolve(here, "src/preload/index.ts") },
        // A sandboxed preload cannot be an ES module.
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    root: resolve(here, "src/renderer"),
    resolve: { conditions: ["cairn-source", "browser", "import", "module", "default"] },
    plugins: [react(), tailwindcss(), cspMeta(), distributionInputs(resolve(here, "src/renderer"))],
    server: { port: 7310, strictPort: true, host: "127.0.0.1" },
    build: {
      outDir: resolve(here, "out/renderer"),
      sourcemap: false,
      // Main and preload stay readable (their stack traces reach the log); the page is minified.
      minify: true,
      // No inline module-preload polyfill: the CSP allows no inline script.
      modulePreload: { polyfill: false },
      // Never inline an asset as a data: URL: a font would then be blocked by `font-src 'self'`, and every file
      // the page uses should be one the app serves (brief §7.1).
      assetsInlineLimit: 0,
      rolldownOptions: {
        input: { index: resolve(here, "src/renderer/index.html"), gallery: resolve(here, "src/renderer/gallery.html") },
      },
    },
  },
});
