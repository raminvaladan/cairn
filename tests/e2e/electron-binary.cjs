// B1, NARSIS runner: makes sure Electron's binary is unpacked in node_modules. On NARSIS a `pnpm install` left
// electron/dist missing (its postinstall had not completed on that slow link, and pnpm counts it as built), so
// `pnpm package` failed reading dist/version. Electron's own install.js does nothing when the binary is there, and
// takes it from ELECTRON_CACHE / electron_config_cache (pointed inside C:\Ramin\Cairn there) before any download.
const { existsSync } = require("node:fs");
const { dirname, join } = require("node:path");
const pkg = require.resolve("electron/package.json", { paths: [join(__dirname, "..", "..", "apps", "desktop")] });
const version = join(dirname(pkg), "dist", "version");
if (existsSync(version)) {
  console.log(`electron binary present (${require("node:fs").readFileSync(version, "utf8").trim()})`);
} else {
  console.log("electron binary missing: running its install.js");
  require(join(dirname(pkg), "install.js"));
}
