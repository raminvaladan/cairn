// @ts-check
/**
 * Packaging: a per-user NSIS installer (no administrator rights) and a portable build, from one script
 * (`pnpm package`). Release files are built locally. The generic update host is populated outside this script.
 *
 * Signing is off but ready (brief §1, docs/DECISIONS.md D-P1-07). The one value that turns it on is
 * CAIRN_SIGN=on. With it on, electron-builder signs every executable and installer with the certificate it reads
 * from its standard variables (CSC_LINK and CSC_KEY_PASSWORD, or WIN_CSC_LINK / WIN_CSC_KEY_PASSWORD), and the build
 * fails if it could not sign, so an unsigned file can never ship by accident while signing is meant to be on.
 * With it off nothing is signed and no certificate is looked for. No code changes either way.
 */
const SIGN = (process.env.CAIRN_SIGN ?? "off") === "on";
const feed = process.env.CAIRN_UPDATE_FEED;
const publisher = process.env.CAIRN_UPDATE_PUBLISHER?.trim();
const localMetadata = process.env.CAIRN_UPDATE_LOCAL === "on";
if (feed) {
  const url = new URL(feed);
  if (!SIGN || !publisher || url.protocol !== "https:" || !/(^|\.)upfork\.dev$/.test(url.hostname) || url.username || url.password || url.search || url.hash) {
    throw new Error("An update feed requires a signed build, a signing publisher and an HTTPS UpFork URL.");
  }
}

const { readFileSync, rmSync } = require("node:fs");
const { join, dirname } = require("node:path");

/**
 * Electron comes from the copy pnpm already installed (node_modules/electron/dist), not from electron-builder's
 * download. Without this, every `pnpm package` asks GitHub for SHASUMS256.txt even when the Electron zip is cached:
 * @electron/get 3.1.0 (inside app-builder-lib 26.18.0) validates a cache hit against checksums it "load[s] fresh every
 * time" (cacheMode Bypass), with a 10-minute request timeout, so a stalled link held packaging for 10 minutes
 * (docs/LESSONS.md P2.3, D-P2-11). The installed copy was checksum-verified by Electron's own postinstall.
 */
/**
 * ripgrep ships bundled (brief §5.4, D-P6-10): the `rg` binary that `@vscode/ripgrep` installed is copied into the
 * app's resources, so grep works in the installed app with nothing fetched at run time. `@vscode/ripgrep` is a
 * dependency of `@cairn/tools`, so it is resolved from there (pnpm does not hoist it to apps/desktop). The grep tool
 * finds it at `<resourcesPath>/ripgrep/rg(.exe)` (packages/tools/src/grep.ts).
 */
const RG_MAIN = require.resolve("@vscode/ripgrep", { paths: [join(__dirname, "..", "..", "packages", "tools")] });
const RG_PATH = require(RG_MAIN).rgPath;
const RG_NAME = process.platform === "win32" ? "rg.exe" : "rg";

const ELECTRON_DIST = join(dirname(require.resolve("electron/package.json")), "dist");
const ELECTRON_VERSION = require("electron/package.json").version;
const distVersion = readFileSync(join(ELECTRON_DIST, "version"), "utf8").trim();
if (distVersion !== ELECTRON_VERSION) {
  throw new Error(`node_modules/electron/dist holds Electron ${distVersion}, but package.json pins ${ELECTRON_VERSION}. Re-run its install.js.`);
}

/** @type {import("electron-builder").Configuration} */
module.exports = {
  appId: "dev.upfork.cairn",
  // What people see (D-P2b-01): installer, shortcuts, the uninstall entry. The app id and the exe name stay as they
  // were, so an installed copy upgrades in place and pinned shortcuts keep working (D-P2b-02).
  productName: "Cairn Code",
  copyright: "UpFork",
  directories: { output: "release", buildResources: "build" },
  // Only the bundles. Everything they need is inside them (electron.vite.config.ts: externalizeDeps false).
  files: ["out/**/*", "package.json", "!out/distribution/**", "!**/.distribution-inputs.json", "!**/*.map"],
  // The ripgrep binary, outside the asar, so grep can execute it (brief §5.4, D-P6-10).
  // The bundled, approved skills (P13): read by the core from <resources>/skills; questions.json there is the
  // architecture questionnaire, editable without touching code (D-P13-02).
  extraResources: [{ from: RG_PATH, to: `ripgrep/${RG_NAME}` }, { from: join(__dirname, "..", "..", "packages", "core", "skills"), to: "skills" }, { from: "out/distribution", to: "distribution" }],
  asar: true,
  electronVersion: ELECTRON_VERSION,
  electronDist: ELECTRON_DIST,
  // An unpacked electronDist is copied as it is, so electron-builder leaves Electron's own sample app and version
  // file in place (it removes them only after its own download). Remove them here, as its download path does.
  afterExtract: async (context) => {
    rmSync(join(context.appOutDir, "resources", "default_app.asar"), { force: true });
    rmSync(join(context.appOutDir, "version"), { force: true });
  },
  // English only (brief §1): drop Chromium's other locale packs from the download.
  electronLanguages: ["en-US"],
  // Electron's fuses, flipped at package time. enableNodeCliInspectArguments stays on in P1 because the packaged
  // build is driven by Playwright through the inspector (D-P1-08); P18 revisits it.
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: true,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
  },
  win: {
    target: ["nsis", "portable"],
    executableName: "Cairn",
    // Generated from assets/brand/cairn-mark.svg by assets/brand/scripts/build-brand.mjs: 16 to 256 px.
    icon: "build/icon.ico",
    requestedExecutionLevel: "asInvoker",
    signExecutable: SIGN,
    forceCodeSigning: SIGN,
    ...(feed && publisher ? { publisherName: publisher, verifyUpdateCodeSignature: true } : {}),
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    packElevateHelper: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    deleteAppDataOnUninstall: false,
    shortcutName: "Cairn Code",
    uninstallDisplayName: "Cairn Code",
    installerIcon: "build/icon.ico",
    uninstallerIcon: "build/icon.ico",
    installerHeaderIcon: "build/icon.ico",
    artifactName: "Cairn-Code-Setup-${version}-${arch}.${ext}",
  },
  portable: {
    requestExecutionLevel: "user",
    artifactName: "Cairn-Code-Portable-${version}-${arch}.${ext}",
  },
  publish: feed || localMetadata ? { provider: "generic", url: feed || "http://127.0.0.1:7311/", useMultipleRangeRequest: false } : null,
};
