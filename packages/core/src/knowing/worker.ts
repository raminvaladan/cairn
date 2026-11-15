/**
 * The indexer's worker thread (M2, D-M2-03): built as its own bundle (`out/main/indexer.js`) and started by the core
 * only while a project is being indexed, so the TypeScript compiler it loads never sits in the core while idle. It is
 * ended a few seconds after its last job, which frees everything it used. It reads the project's files and answers with
 * what it found; it writes nothing, calls nothing, and has no database.
 */
import { parentPort } from "node:worker_threads";
import { processFile, type FileJob, type FileResult } from "./process.js";

interface Job {
  id: number;
  root: string;
  files: FileJob[];
}

parentPort?.on("message", (job: Job) => {
  void (async () => {
    const results: FileResult[] = [];
    for (const f of job.files) results.push(await processFile(job.root, f));
    parentPort?.postMessage({ id: job.id, results });
  })();
});
