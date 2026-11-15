/**
 * The indexer's work on one file (M2): read it, fingerprint it, refuse it when the secret scanner flags it, and parse it
 * when it is TypeScript or JavaScript. Runs in the indexer's worker thread in the app (this module loads the compiler),
 * or in the core under tests and the CLI. Never throws: a file that cannot be read is a result with its reason.
 */
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { redactString } from "@cairn/logging";
import { credentialContent } from "@cairn/tools";
import { GENERATED } from "./walk.js";
import { langOf, parseSource, type Parsed } from "./parse.js";

/** Largest file parsed (bigger ones are listed and fingerprinted by size and time only). */
export const MAX_PARSE_BYTES = 1_500_000;
/** Largest file read to fingerprint its bytes. */
export const MAX_HASH_BYTES = 8_000_000;

export interface FileJob {
  rel: string;
  size: number;
  mtimeMs: number;
}

export interface FileResult {
  rel: string;
  size: number;
  mtimeMs: number;
  /** SHA-256 of the bytes (hex), or `size:mtime` for a file too large to read. */
  fp: string;
  lang: "typescript" | "javascript" | "other";
  /** The secret scanner flagged the content: nothing of this file is kept. */
  secret?: boolean;
  /** Not parsed (too large, generated, unreadable), with why. */
  skipped?: string;
  parsed?: Parsed;
}

async function readAll(path: string, size: number): Promise<Buffer> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const { bytesRead } = await fh.read(buf, read, size - read, read);
      if (bytesRead <= 0) break;
      read += bytesRead;
    }
    return buf.subarray(0, read);
  } finally {
    await fh.close();
  }
}

/** Every name, signature and comment kept from a file passes the logs' scanner; a flagged one is withheld. */
export function scrub(p: Parsed): Parsed {
  const clean = (s: string) => redactString(s) === s;
  const defs = p.defs.filter((d) => clean(d.name) && (!d.container || clean(d.container))).map((d) => (clean(d.signature) ? d : { ...d, signature: `${d.kind} ${d.name} (signature withheld: it looked like a secret)` }));
  const uses = Object.fromEntries(Object.entries(p.uses).filter(([name]) => clean(name)));
  return { ...p, defs, uses, leading: clean(p.leading) ? p.leading : "" };
}

export async function processFile(root: string, job: FileJob): Promise<FileResult> {
  const lang = langOf(job.rel);
  const base = { rel: job.rel, size: job.size, mtimeMs: job.mtimeMs, lang };
  if (job.size > MAX_HASH_BYTES) return { ...base, fp: `size:${job.size}:${job.mtimeMs}`, skipped: "too large to read" };
  let bytes: Buffer;
  try {
    bytes = await readAll(join(root, job.rel), job.size);
  } catch (error) {
    return { ...base, fp: `size:${job.size}:${job.mtimeMs}`, skipped: `unreadable: ${error instanceof Error ? error.message.slice(0, 120) : "error"}` };
  }
  const fp = createHash("sha256").update(bytes).digest("hex");
  if (lang === "other") return { ...base, fp };
  if (job.size > MAX_PARSE_BYTES) return { ...base, fp, skipped: "too large to parse" };
  if (GENERATED.test(job.rel)) return { ...base, fp, skipped: "generated" };
  const text = bytes.toString("utf8");
  // A file whose content the credentials check flags (a private key block, a cloud key, a key-shaped assignment: brief
  // §5.8's file scanner) is not indexed at all: no name, no signature, no summary from it is stored. Every piece of
  // text kept from any other file still goes through the logs' scanner, which also flags ordinary code (long hex or
  // base64 runs), so it withholds that piece, never the whole file (D-M2-05).
  if (credentialContent(text).secret) return { ...base, fp, secret: true };
  try {
    return { ...base, fp, parsed: scrub(parseSource(job.rel, text)) };
  } catch (error) {
    return { ...base, fp, skipped: `could not be parsed: ${error instanceof Error ? error.message.slice(0, 120) : "error"}` };
  }
}
