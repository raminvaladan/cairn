import { KeyRound, WifiOff, Globe, Hourglass } from "lucide-react";
import { useEffect, useState } from "react";
import type { Timeline } from "../lib/timeline";
import { waitedWords } from "../lib/timeline";
import { Button } from "../ui/controls";
import { NoticeParts } from "../ui/notice";
import { cx } from "../ui/presence";
import { UpForkSignIn } from "./Mcp";

const TITLE = {
  connection: "Waiting for the connection",
  provider_refused: "Waiting for a different network",
  sign_in: "Waiting for you to sign in again",
  provider_busy: "Waiting for the provider",
} as const;

/**
 * P14b: the session is waiting, not stopped (Ramin, 2026-11-13). Shown above the composer for as long as it waits:
 * what happened, why, what Cairn is doing, what you can do, and for how long it has waited. For an ended sign-in, the
 * key can be entered again here; the task goes on by itself as soon as it works.
 */
export function WaitingBanner({ connection }: { connection: NonNullable<Timeline["connection"]> }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // One tick a second while a session waits (and only then): the elapsed time.
    const t = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(t);
  }, []);
  const Icon = connection.reason === "sign_in" ? KeyRound : connection.reason === "provider_refused" ? Globe : connection.reason === "provider_busy" ? Hourglass : WifiOff;
  return (
    <div className="rounded-xl border border-warning/30 bg-warning-soft px-3 py-2.5" data-testid="connection-waiting" data-reason={connection.reason} role="status" aria-live="polite">
      <div className="flex min-w-0 items-start gap-2.5">
        <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 flex-1 text-[12.5px]">
          <p className="font-medium text-foreground">
            {TITLE[connection.reason]}
            <span className="font-normal text-muted-foreground tabular-nums"> · {waitedWords(now - connection.since)}</span>
          </p>
          <p className="mt-0.5 break-words text-foreground/85">{connection.notice.what}</p>
          <NoticeParts notice={connection.notice} />
          {connection.reason === "sign_in" &&
            (connection.accountId === "upfork" || connection.provider === "UpFork" ? (
              // P9: an UpFork account signs in again in the browser; the task goes on by itself when it is done.
              <div className="mt-2">
                <UpForkSignIn label="Sign in to UpFork again" />
              </div>
            ) : (
              <SignInAgain accountId={connection.accountId} provider={connection.provider} />
            ))}
        </div>
      </div>
    </div>
  );
}

function SignInAgain({ accountId, provider }: { accountId: string; provider: string }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | undefined>(undefined);
  const submit = async (): Promise<void> => {
    if (!key.trim()) return;
    setBusy(true);
    setResult(undefined);
    try {
      const r = await window.cairn.providers.setKey(accountId, key.trim());
      if (!r.ok) setResult(r.error);
      else if (!r.report.ok) setResult(`${provider} did not accept this key: ${r.report.summary} Nothing was stored; the task still waits. Check the key and try again.`);
      else setKey("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="mt-2 flex min-w-0 flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        placeholder={`Paste the key for ${provider}`}
        aria-label={`The key for ${provider}`}
        data-testid="sign-in-key"
        className={cx("h-8 min-w-0 flex-1 basis-56 rounded-lg border bg-card px-2.5 text-[12.5px] text-foreground placeholder:text-subtle-foreground", "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring")}
      />
      <Button size="sm" type="submit" disabled={busy || !key.trim()} data-testid="sign-in-again">
        {busy ? "Checking the key…" : "Sign in again"}
      </Button>
      {result && (
        <p className="w-full break-words text-[12px] text-danger" role="alert" data-testid="sign-in-result">
          {result}
        </p>
      )}
    </form>
  );
}
