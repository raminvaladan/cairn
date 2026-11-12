/**
 * `cairn run`: one session from the terminal, with no window (brief §12, P5). It starts the same core entry the app
 * starts, sends it the same messages, and the session is written to the same kind of log; progress is printed for a
 * person, or as one JSON object per line with `--json`. The exit code says how it ended (see {@link EXIT}).
 */
import { createInterface } from "node:readline";
import { CoreChild, CoreExitedError, cliMasterKeyHex, type AccountView, type CoreToMain, type RunOutcome, type SessionAction, type StoredEvent } from "@cairn/core";

/** The documented exit codes of `cairn run`. */
export const EXIT = { done: 0, failed: 1, usage: 2, stopped: 3, needs_user: 4, cancelled: 130 } as const;

export const RUN_USAGE = `Usage: cairn run "<task>" [options]
       cairn run --session <id> (--continue | --resume | --answer "<text>" | "<message>") [options]

Runs one session with no window and exits when its turn ends.

Options:
  --model <key>        The model to use (a model of an account in the data directory).
  --base-url <url>     A provider's base address; with --format, adds it as an account the first time
                       (its key is read from the CAIRN_API_KEY environment variable, never from an option).
  --format <f>         openai or anthropic (with --base-url).
  --folder <dir>       A project folder (repeatable; default: the current folder).
  --mode <mode>        manual, accept_edits, plan, bypass or auto (default manual).
  --title <text>       The session's title (default: the start of the task).
  --switch-model <key> With --continue: go on with another model of the same account.
  --data-dir <dir>     Where the database is (default: %APPDATA%\\Cairn\\cli).
  --log-dir <dir>      Where logs go.
  --json               One JSON object per line on stdout: every event, then the outcome.

Exit codes:
  0    done: the model finished the turn
  1    failed: the model call failed (nothing is lost; continue later) or Cairn could not start
  2    usage: the command line was wrong
  3    stopped by a limit: the step ceiling, the loop detector, or a full context
  4    needs the user: the model asked a question (answer with --session <id> --answer "...")
  130  cancelled (Ctrl+C)
`;

export interface RunArgs {
  text?: string;
  session?: string;
  continue: boolean;
  resume: boolean;
  answer?: string;
  model?: string;
  switchModel?: string;
  baseUrl?: string;
  format?: "openai" | "anthropic";
  folders: string[];
  mode: "manual" | "accept_edits" | "plan" | "bypass" | "auto";
  title?: string;
  dataDir: string;
  logDir: string;
  json: boolean;
}

export function parseRunArgs(argv: string[], defaults: { dataDir: string; logDir: string; cwd: string }): RunArgs | string {
  const a: RunArgs = { continue: false, resume: false, folders: [], mode: "manual", dataDir: defaults.dataDir, logDir: defaults.logDir, json: false };
  const value = (i: number): string | undefined => {
    const v = argv[i];
    return v === undefined || v.startsWith("--") ? undefined : v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const takes = (name: string): string => {
      const v = value(i + 1);
      if (v === undefined) throw new UsageError(`${name} needs a value`);
      i++;
      return v;
    };
    try {
      switch (arg) {
        case "--session": a.session = takes(arg); break;
        case "--continue": a.continue = true; break;
        case "--resume": a.resume = true; break;
        case "--answer": a.answer = takes(arg); break;
        case "--model": a.model = takes(arg); break;
        case "--switch-model": a.switchModel = takes(arg); break;
        case "--base-url": a.baseUrl = takes(arg).replace(/\/+$/, ""); break;
        case "--format": {
          const f = takes(arg);
          if (f !== "openai" && f !== "anthropic") return "--format is openai or anthropic";
          a.format = f;
          break;
        }
        case "--folder": a.folders.push(takes(arg)); break;
        case "--mode": {
          const m = takes(arg);
          if (!["manual", "accept_edits", "plan", "bypass", "auto"].includes(m)) return `Unknown mode ${m}`;
          a.mode = m as RunArgs["mode"];
          break;
        }
        case "--title": a.title = takes(arg); break;
        case "--data-dir": a.dataDir = takes(arg); break;
        case "--log-dir": a.logDir = takes(arg); break;
        case "--json": a.json = true; break;
        default:
          if (arg.startsWith("-")) return `Unknown option ${arg}`;
          if (a.text !== undefined) return `Unexpected argument ${arg} (put the task in quotes)`;
          a.text = arg;
      }
    } catch (error) {
      if (error instanceof UsageError) return error.message;
      throw error;
    }
  }
  const actions = [a.continue, a.resume, a.answer !== undefined].filter(Boolean).length;
  if (actions > 1) return "Use only one of --continue, --resume and --answer";
  if (a.session === undefined && (actions > 0 || a.switchModel)) return "--continue, --resume, --answer and --switch-model need --session <id>";
  if (a.session === undefined && !a.text) return "Give the task in quotes";
  if (a.session !== undefined && actions === 0 && !a.text) return "With --session, give a message, --continue, --resume or --answer";
  if (actions > 0 && a.text) return "A message cannot go with --continue, --resume or --answer";
  if (a.baseUrl && !a.format) return "--base-url needs --format openai or anthropic";
  if (a.folders.length === 0) a.folders.push(defaults.cwd);
  return a;
}

class UsageError extends Error {}

interface Out {
  json: boolean;
  line(obj: unknown): void;
  progress(text: string): void;
  answer(text: string): void;
}

function output(json: boolean): Out {
  return {
    json,
    line: (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`),
    progress: (text) => {
      if (!json) process.stderr.write(text);
    },
    answer: (text) => {
      if (!json) process.stdout.write(text);
    },
  };
}

/** What a person sees of an event: the model's text as it arrives on stdout, tool steps and stops on stderr. */
function showEvent(out: Out, e: StoredEvent, state: { midLine: boolean }): void {
  const breakLine = (): void => {
    if (state.midLine) {
      out.answer("\n");
      state.midLine = false;
    }
  };
  switch (e.type) {
    case "message.model.delta":
      out.answer(e.payload.text);
      state.midLine = !e.payload.text.endsWith("\n");
      return;
    case "message.model.abandoned":
      breakLine();
      if (e.payload.reason !== "failed") out.progress(`· (the reply above was cut: ${e.payload.reason}; asking again)\n`);
      return;
    case "tool.call.requested":
      breakLine();
      out.progress(`· ${e.payload.tool} ${JSON.stringify(e.payload.input).slice(0, 160)}\n`);
      return;
    case "tool.result":
      out.progress(`  ${e.payload.ok ? "ok" : "not ok"}: ${e.payload.output.split("\n")[0]?.slice(0, 160) ?? ""}\n`);
      return;
    case "question.asked":
      breakLine();
      out.progress(`? ${e.payload.question}${e.payload.options.length > 0 ? `\n  options: ${e.payload.options.join(" | ")}` : ""}\n`);
      return;
    case "error":
      breakLine();
      out.progress(`! ${e.payload.where}: ${e.payload.message}${e.payload.retryable ? " (retrying)" : ""}\n`);
      return;
    case "context.compacted":
      out.progress(`· context ${e.payload.step === "summarise" ? "summarised" : "trimmed of stale results"}: ${e.payload.tokensBefore} → ${e.payload.tokensAfter} tokens\n`);
      return;
    case "turn.ended":
      breakLine();
      return;
    default:
      return;
  }
}

async function chooseModel(core: CoreChild, a: RunArgs): Promise<{ accountId: string; modelKey: string } | string> {
  const listed = await core.request({ kind: "providers.list", dir: a.dataDir });
  if (listed.kind !== "providers.list.result") return listed.kind === "error" ? listed.message : "Could not list provider accounts.";
  let accounts: AccountView[] = listed.accounts;
  let account: AccountView | undefined;
  if (a.baseUrl && a.format) {
    account = accounts.find((x) => x.baseUrl.replace(/\/+$/, "") === a.baseUrl && x.format === a.format && x.hasKey);
    if (!account) {
      const apiKey = process.env["CAIRN_API_KEY"];
      if (!apiKey) return "No account for this base address yet: set CAIRN_API_KEY to its key (it is stored encrypted, never printed).";
      const added = await core.request({ kind: "providers.add", dir: a.dataDir, input: { provider: "custom", format: a.format, label: new URL(a.baseUrl).host, baseUrl: a.baseUrl, apiKey } });
      if (added.kind !== "providers.add.result") return added.kind === "error" ? added.message : "Could not add the account.";
      if (!added.outcome.ok) return `The key could not be used: ${added.outcome.report.summary}`;
      account = added.outcome.account;
      accounts = [...accounts, account];
    }
  }
  const pool = account ? [account] : accounts.filter((x) => x.hasKey);
  const modelKey = a.model ?? pool.flatMap((x) => x.models.filter((m) => m.enabled)).at(0)?.modelKey;
  if (!modelKey) return "Name a model with --model (no model is ticked in this data directory).";
  const owner = pool.find((x) => x.models.some((m) => m.modelKey === modelKey));
  if (!owner) return `No account here has the model "${modelKey}".`;
  if (!owner.models.find((m) => m.modelKey === modelKey)?.enabled) {
    const keys = [...owner.models.filter((m) => m.enabled).map((m) => m.modelKey), modelKey];
    await core.request({ kind: "providers.models.set", dir: a.dataDir, accountId: owner.id, modelKeys: keys });
  }
  return { accountId: owner.id, modelKey };
}

export async function runCommand(a: RunArgs): Promise<number> {
  const out = output(a.json);
  const fail = (message: string): number => {
    if (a.json) out.line({ type: "outcome", outcome: { status: "failed", reason: "setup", detail: message, steps: 0 }, exitCode: EXIT.failed });
    else process.stderr.write(`cairn: ${message}\n`);
    return EXIT.failed;
  };
  let core: CoreChild;
  try {
    core = await CoreChild.start({ logDir: a.logDir });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  let interrupted = 0;
  let sessionId = a.session ?? "";
  const onSigint = (): void => {
    interrupted++;
    if (interrupted === 1 && sessionId) {
      out.progress("\ncairn: cancelling… (Ctrl+C again to quit at once)\n");
      void core.request({ kind: "session.cancel", sessionId }).catch(() => undefined);
    } else void core.stop(true);
  };
  process.on("SIGINT", onSigint);
  try {
    const unlocked = await core.request({ kind: "secure.unlock", keyHex: cliMasterKeyHex(a.dataDir) });
    if (unlocked.kind !== "ok") return fail("Secure storage could not be opened.");

    let run: SessionAction;
    if (a.session === undefined) {
      const model = await chooseModel(core, a);
      if (typeof model === "string") return fail(model);
      const text = a.text as string;
      run = { action: "start", title: a.title ?? text.replace(/\s+/g, " ").slice(0, 80), model, folders: a.folders, mode: a.mode, text };
    } else if (a.answer !== undefined) run = { action: "answer", sessionId: a.session, text: a.answer };
    else if (a.resume) run = { action: "resume", sessionId: a.session };
    else if (a.continue) {
      let switchTo: { accountId: string; modelKey: string } | undefined;
      if (a.switchModel) {
        const m = await chooseModel(core, { ...a, model: a.switchModel });
        if (typeof m === "string") return fail(m);
        switchTo = m;
      }
      run = { action: "continue", sessionId: a.session, ...(switchTo ? { switchTo } : {}) };
    } else run = { action: "send", sessionId: a.session, text: a.text as string };

    // A person at a terminal answers questions in this run; anything else (a pipe, --json) stops with code 4.
    const interactive = !a.json && process.stdin.isTTY === true;
    const shown = { midLine: false };
    const onMessage = (m: CoreToMain): void => {
      if (m.kind === "session.accepted") {
        sessionId = m.sessionId;
        if (a.json) out.line({ type: "accepted", sessionId });
        else out.progress(`cairn: session ${sessionId}\n`);
      } else if (m.kind === "session.event") {
        const e = m.event as unknown as StoredEvent;
        if (a.json) out.line({ type: "event", event: e });
        else showEvent(out, e, shown);
        if (interactive && e.type === "question.asked") void askPerson(core, a.dataDir, e.sessionId, e.payload.question);
      }
    };
    const reply = await core.request({ kind: "session.run", dir: a.dataDir, run, onQuestion: interactive ? "wait" : "stop" }, onMessage);
    if (reply.kind !== "session.outcome") return fail(reply.kind === "error" ? reply.message : `Unexpected reply ${reply.kind}.`);
    return report(out, reply.sessionId, reply.outcome, interrupted > 0);
  } catch (error) {
    if (error instanceof CoreExitedError && interrupted > 0) {
      if (a.json) out.line({ type: "outcome", sessionId, outcome: { status: "cancelled", reason: "cancelled", steps: 0 }, exitCode: EXIT.cancelled });
      return EXIT.cancelled;
    }
    return fail(error instanceof Error ? error.message : String(error));
  } finally {
    process.off("SIGINT", onSigint);
    await core.stop();
  }
}

function exitCode(outcome: RunOutcome): number {
  return EXIT[outcome.status];
}

function report(out: Out, sessionId: string, outcome: RunOutcome, interrupted: boolean): number {
  const code = interrupted && outcome.status === "cancelled" ? EXIT.cancelled : exitCode(outcome);
  if (out.json) {
    out.line({ type: "outcome", sessionId, outcome, exitCode: code });
    return code;
  }
  const words: Record<RunOutcome["status"], string> = { done: "done", stopped: "stopped by a limit", failed: "failed", cancelled: "cancelled", needs_user: "needs your answer" };
  process.stderr.write(`\ncairn: ${words[outcome.status]} after ${outcome.steps} model step${outcome.steps === 1 ? "" : "s"}.\n`);
  if (outcome.detail && outcome.status !== "done") process.stderr.write(`${outcome.detail}\n`);
  if (outcome.status === "needs_user" && outcome.question) {
    process.stderr.write(`\nThe question: ${outcome.question.question}\nAnswer with: cairn run --session ${sessionId} --answer "<your answer>"\n`);
  }
  if (outcome.status === "failed" || outcome.status === "stopped" || outcome.status === "cancelled") {
    process.stderr.write(`Go on with: cairn run --session ${sessionId} --continue\n`);
  }
  return code;
}

async function askPerson(core: CoreChild, dir: string, sessionId: string, question: string): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const text = await new Promise<string>((resolve) => rl.question(`${question}\n> `, resolve));
  rl.close();
  await core.request({ kind: "session.run", dir, run: { action: "answer", sessionId, text }, onQuestion: "wait" });
}
