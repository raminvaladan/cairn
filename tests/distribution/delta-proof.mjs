// Reconstruct an NSIS candidate over a loopback Range server using the exact downloader shipped by Cairn.
import { rejects, strictEqual } from "node:assert";
import { createHash } from "node:crypto";
import { createReadStream, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

const [oldFile, candidateFile] = process.argv.slice(2);
if (!oldFile || !candidateFile) throw new Error("Pass the old and candidate NSIS installers, with their .blockmap files alongside.");
const require = createRequire(new URL("../../apps/desktop/package.json", import.meta.url));
const updater = dirname(require.resolve("electron-updater/package.json"));
const { GenericDifferentialDownloader } = require(join(updater, "out/differentialDownloader/GenericDifferentialDownloader.js"));
const candidateSize = statSync(candidateFile).size;
const oldMap = JSON.parse(gunzipSync(readFileSync(`${oldFile}.blockmap`)).toString("utf8"));
const newMap = JSON.parse(gunzipSync(readFileSync(`${candidateFile}.blockmap`)).toString("utf8"));
/** @param {string} path */
const sha = async (path) => {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("base64");
};
const expected = await sha(candidateFile);
const dir = mkdtempSync(join(tmpdir(), "cairn-delta-proof-"));
let tamper = false;
let requested = 0;
let transfers = 0;
const server = createServer((req, res) => {
  const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
  if (req.url !== "/candidate.exe" || !range) { res.writeHead(416).end(); return; }
  const start = Number(range[1]);
  const end = Number(range[2]);
  if (start > end || end >= candidateSize) { res.writeHead(416).end(); return; }
  const bytes = end - start + 1;
  requested += bytes;
  transfers++;
  res.writeHead(206, {
    "Accept-Ranges": "bytes",
    "Content-Range": `bytes ${start}-${end}/${candidateSize}`,
    "Content-Length": bytes,
  });
  const stream = createReadStream(candidateFile, { start, end });
  stream.once("error", (error) => res.destroy(error));
  if (tamper) stream.once("data", (bytes) => {
    if (Buffer.isBuffer(bytes) && bytes.length > 0) bytes[0] = bytes.readUInt8(0) ^ 1;
  });
  stream.pipe(res);
});
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port: 7311, host: "127.0.0.1" }, () => resolve(undefined));
  });
  const executor = {
    createRequest: request,
    /** @param {import("node:http").ClientRequest} req @param {(error: Error) => void} reject */
    addErrorAndTimeoutHandlers(req, reject) {
      req.once("error", reject);
      req.setTimeout(10_000, () => req.destroy(new Error("Loopback range request timed out")));
    },
  };
  const reconstructed = join(dir, "reconstructed.exe");
  const originalDigest = await sha(oldFile);
  /** @param {string} newFile */
  const apply = (newFile) => new GenericDifferentialDownloader({ sha512: expected, size: candidateSize }, executor, {
    logger: { info: console.log, warn: console.warn, error: console.error },
    oldFile,
    newFile,
    newUrl: new URL("http://127.0.0.1:7311/candidate.exe"),
    isUseMultipleRangeRequest: false,
  }).download(oldMap, newMap);
  await apply(reconstructed);
  strictEqual(await sha(reconstructed), expected);
  if (!transfers || requested >= candidateSize) throw new Error("The candidate did not exercise both reused bytes and HTTP ranges.");
  console.log(JSON.stringify({ transfers, requested, reused: candidateSize - requested, candidateSize }));
  tamper = true;
  await rejects(() => apply(join(dir, "tampered.exe")), /checksum mismatch/i);
  strictEqual(await sha(oldFile), originalDigest);
  console.log("Altered HTTP bytes were rejected. The old installer is intact.");
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve(undefined)));
  rmSync(dir, { recursive: true, force: true });
}
