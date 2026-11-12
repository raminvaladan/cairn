/**
 * Runs the fake provider from a script file, for hand testing and for other processes' tests:
 *   node packages/providers/dist/fake/cli.js --script path/to/script.json [--port 7313]
 * Prints one line `fake provider listening on http://127.0.0.1:<port>/v1` and serves until stopped (Ctrl+C).
 */
import { dirname, resolve } from "node:path";
import { FakeProvider } from "./server.js";
import { loadFakeScript } from "./script.js";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const scriptPath = arg("--script");
if (!scriptPath) {
  process.stderr.write("usage: cli.js --script <file.json> [--port 7313]\n");
  process.exit(2);
}
const path = resolve(scriptPath);
const fake = new FakeProvider({ script: loadFakeScript(path), baseDir: dirname(path) });
await fake.start(Number(arg("--port") ?? 7313));
process.stdout.write(`fake provider listening on ${fake.baseUrl}\n`);
const stop = (): void => void fake.stop().then(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
