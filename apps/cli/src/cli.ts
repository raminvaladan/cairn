/**
 * `cairn`: the headless runner (brief §3.1). In P1 it starts the same core entry the app starts, under plain Node,
 * and answers the same ping. `cairn run` (one task, one session, exit code) arrives with the agent loop.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION, pingCore } from "@cairn/core";
import { RUN_USAGE, parseRunArgs, runCommand } from "./run.js";

const USAGE = `Usage: cairn <command> [--log-dir <dir>] [--json]

Commands:
  run       Run one session with no window: cairn run "<task>" (cairn run --help for its options and exit codes).
  ping      Start the core headless, send it a ping, print its version and process id.
  version   Print the CLI's protocol version.
`;

interface Args {
  command: string | undefined;
  logDir: string;
  json: boolean;
}

function defaultLogDir(): string {
  const base =
    process.platform === "win32"
      ? (process.env["APPDATA"] ?? join(homedir(), "AppData", "Roaming"))
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : (process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"));
  return join(base, "Cairn", "logs", "cli");
}

/** The CLI's own data directory (D-P5-10): its database and its key file, apart from the app's. */
function defaultDataDir(): string {
  return process.env["CAIRN_DATA_DIR"] ?? join(defaultLogDir(), "..", "..", "cli");
}

function parseArgs(argv: string[]): Args | string {
  const args: Args = { command: undefined, logDir: process.env["CAIRN_LOG_DIR"] ?? defaultLogDir(), json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--log-dir") {
      const dir = argv[++i];
      if (!dir) return "--log-dir needs a directory";
      args.logDir = dir;
    } else if (a === "-h" || a === "--help") args.command = "help";
    else if (a?.startsWith("-")) return `Unknown option ${a}`;
    else if (!args.command) args.command = a;
    else return `Unexpected argument ${a}`;
  }
  return args;
}

export async function main(): Promise<number> {
  if (process.argv[2] === "run") {
    const rest = process.argv.slice(3);
    if (rest.includes("--help") || rest.includes("-h")) {
      process.stdout.write(RUN_USAGE);
      return 0;
    }
    const run = parseRunArgs(rest, { dataDir: defaultDataDir(), logDir: process.env["CAIRN_LOG_DIR"] ?? defaultLogDir(), cwd: process.cwd() });
    if (typeof run === "string") {
      process.stderr.write(`${run}\n\n${RUN_USAGE}`);
      return 2;
    }
    return runCommand(run);
  }
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === "string") {
    process.stderr.write(`${args}\n\n${USAGE}`);
    return 2;
  }
  switch (args.command) {
    case "ping": {
      try {
        const { core, roundTripMs } = await pingCore(args.logDir);
        if (args.json) process.stdout.write(`${JSON.stringify({ ok: true, core, roundTripMs })}\n`);
        else
          process.stdout.write(
            `pong from core ${core.version} (pid ${core.pid}, ${core.runtime} ${core.nodeVersion}) in ${roundTripMs.toFixed(1)} ms\n`,
          );
        return 0;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (args.json) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
        else process.stderr.write(`cairn: ${message}\n`);
        return 1;
      }
    }
    case "version":
      process.stdout.write(`cairn protocol ${PROTOCOL_VERSION}\n`);
      return 0;
    case "help":
      process.stdout.write(USAGE);
      return 0;
    default:
      process.stderr.write(args.command ? `Unknown command ${args.command}\n\n${USAGE}` : USAGE);
      return 2;
  }
}

