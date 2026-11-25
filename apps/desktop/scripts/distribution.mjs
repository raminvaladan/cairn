import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

function owningPackage(file) {
  for (let dir = dirname(resolve(file)); dirname(dir) !== dir; dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      if (pkg.name && pkg.version) return { dir, pkg };
    }
  }
  throw new Error(`No package owns ${file}`);
}

export function writeDistributionFiles({ desktop, electronManifest, ripgrep, publisher, version }) {
  const output = join(desktop, "out", "distribution");
  mkdirSync(output, { recursive: true });
  const dependencies = new Map();
  for (const kind of ["main", "preload", "renderer"]) {
    const paths = JSON.parse(readFileSync(join(desktop, "out", kind, ".distribution-inputs.json"), "utf8"));
    for (const path of paths) {
      const { dir, pkg } = owningPackage(path);
      dependencies.set(`${pkg.name}@${pkg.version}`, { dir, pkg, type: "library" });
    }
  }
  for (const file of [electronManifest, ripgrep]) {
    const { dir, pkg } = owningPackage(file);
    dependencies.set(`${pkg.name}@${pkg.version}`, { dir, pkg, type: "framework" });
  }
  const notices = ["Cairn Code third-party notices", "Chromium and its bundled components: see LICENSES.chromium.html next to the Cairn executable.", ""];
  const components = [...dependencies.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, { dir, pkg, type }]) => {
    if (!pkg.license) throw new Error(`No declared licence for ${id}`);
    notices.push(`=== ${id} (${pkg.license}) ===`);
    const files = readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && /^(licen[cs]e|copying|notice|ofl|unlicense)([.-].*)?$/i.test(f.name));
    const fallback = id === "lazy-val@1.0.5" ? join(desktop, "build", "licenses", "lazy-val@1.0.5.txt") : undefined;
    if (files.length === 0 && !fallback) throw new Error(`No bundled licence text for ${id}`);
    if (files.length === 0 && fallback) notices.push(readFileSync(fallback, "utf8").trimEnd(), "");
    for (const { name } of files) notices.push(`--- ${name} ---`, readFileSync(join(dir, name), "utf8").trimEnd(), "");
    const parts = pkg.name.split("/");
    const name = parts.at(-1);
    const group = parts.length === 2 ? parts[0] : undefined;
    const purl = `pkg:npm/${parts.map(encodeURIComponent).join("/")}@${encodeURIComponent(pkg.version)}`;
    return { type, "bom-ref": purl, name, ...(group ? { group } : {}), version: pkg.version, purl, licenses: [{ license: { name: pkg.license } }] };
  });
  notices.push("=== Cairn Code (Apache-2.0) ===", readFileSync(join(desktop, "..", "..", "LICENSE"), "utf8"));
  writeFileSync(join(output, "THIRD-PARTY-NOTICES.txt"), notices.join("\n"));
  writeFileSync(join(output, "cairn.cdx.json"), JSON.stringify({
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: { component: { type: "application", name: "Cairn Code", version, licenses: [{ license: { id: "Apache-2.0" } }] } },
    components,
  }, null, 2) + "\n");
  writeFileSync(join(output, "update-policy.json"), JSON.stringify({ publisher }) + "\n");
}

export async function writeChecksums(output, version) {
  const names = readdirSync(output).filter((name) =>
    (name.startsWith(`Cairn-Code-Setup-${version}-`) || name.startsWith(`Cairn-Code-Portable-${version}-`)) &&
    /\.exe(?:\.blockmap)?$/.test(name)).sort();
  if (!names.some((name) => name.startsWith("Cairn-Code-Setup-") && name.endsWith(".exe")) ||
    !names.some((name) => name.startsWith("Cairn-Code-Portable-") && name.endsWith(".exe"))) {
    throw new Error("The release is missing an installer or portable executable.");
  }
  // D-P1-15 gives the installer and portable executable separate size budgets.
  for (const name of names.filter((name) => name.endsWith(".exe"))) {
    const limitMiB = name.startsWith("Cairn-Code-Setup-") ? 120 : 110;
    const actualMiB = statSync(join(output, name)).size / 1024 ** 2;
    if (actualMiB > limitMiB) throw new Error(`${name} is ${actualMiB.toFixed(2)} MiB, over its ${limitMiB} MiB budget.`);
  }
  const lines = await Promise.all(names.map(async (name) => {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(join(output, name))) hash.update(chunk);
    return `${hash.digest("hex")}  ${name}`;
  }));
  writeFileSync(join(output, "SHA256SUMS.txt"), lines.join("\n") + "\n");
}
