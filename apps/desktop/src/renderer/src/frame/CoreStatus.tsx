import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { ConnectionStatus, CoreStatus, PingResult } from "@cairn/protocol";
import { IconButton } from "../ui/controls";
import { cx } from "../ui/presence";

/**
 * The core's state at the foot of the sidebar: running or restarting, how many restarts, and the last ping. The one
 * piece of the frame that is real in P2 (it is P1's ping), so its test ids stay: core-state, core-restarts,
 * ping-result (with data-ok and data-pid), ping-button. It pings once whenever the core becomes ready.
 */
export function CoreStatusRow() {
  const [status, setStatus] = useState<CoreStatus | undefined>(undefined);
  const [ping, setPing] = useState<PingResult | undefined>(undefined);
  const [pinging, setPinging] = useState(false);

  // A plain browser preview of the dev server has no preload bridge: say so instead of failing.
  const bridge = typeof window.cairn === "object" ? window.cairn : undefined;

  const runPing = useCallback(async () => {
    if (!bridge) return;
    setPinging(true);
    try {
      setPing(await bridge.ping());
    } catch (error) {
      setPing({ v: 1, ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setPinging(false);
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    // A ping belongs to one core process: when the core stops or restarts, its last result is dropped, so the row never
    // shows a dead process's ping as current (P11 follow-up). The next ready status pings again.
    const stop = bridge.onCoreStatus((s) => {
      setStatus(s);
      if (s.state !== "ready") setPing(undefined);
    });
    void bridge.getCoreStatus().then(setStatus);
    return stop;
  }, [bridge]);

  const readyPid = status?.state === "ready" ? status.core?.pid : undefined;
  useEffect(() => {
    if (readyPid !== undefined) void runPing();
  }, [readyPid, runPing]);

  const state = status?.state ?? "starting";
  const tone = state === "ready" ? "bg-success" : state === "restarting" ? "bg-warning" : state === "stopped" ? "bg-danger" : "bg-subtle-foreground";
  const restarts = status?.restarts ?? 0;
  return (
    <div className="mt-1 flex h-8 min-w-0 items-center gap-2 pr-0.5 pl-2 text-[12px] text-muted-foreground" aria-live="polite">
      <span aria-hidden className={cx("size-1.5 shrink-0 rounded-full", tone, state !== "ready" && "animate-pulse-soft motion-reduce:animate-none")} />
      <span className="min-w-0 flex-1 truncate">
        <span data-testid="core-state" data-state={state} title={status?.core ? `Core process ${status.core.pid}` : undefined}>
          {describe(status, bridge !== undefined)}
        </span>
        <span aria-hidden> · </span>
        <span
          data-testid="ping-result"
          data-ok={ping ? String(ping.ok) : undefined}
          data-pid={ping?.ok ? ping.core.pid : undefined}
          title={ping?.ok ? `Core ${ping.core.version}, process ${ping.core.pid}` : ping?.error}
        >
          {ping === undefined ? "no ping yet" : ping.ok ? `${ping.coreRoundTripMs.toFixed(1)} ms` : "ping failed"}
        </span>
        <span aria-hidden> · </span>
        <span className="tabular-nums">
          <span data-testid="core-restarts">{restarts}</span> {restarts === 1 ? "restart" : "restarts"}
        </span>
      </span>
      <IconButton size="sm" label="Ping the core" data-testid="ping-button" disabled={pinging} onClick={() => void runPing()}>
        <RefreshCw aria-hidden className={cx("size-3.5", pinging && "animate-spin motion-reduce:animate-none")} />
      </IconButton>
    </div>
  );
}

function describe(status: CoreStatus | undefined, bridged = true): string {
  if (!bridged) return "No core (browser preview)";
  if (!status) return "Core starting";
  switch (status.state) {
    case "ready":
      return "Core running";
    case "starting":
      return "Core starting";
    case "restarting":
      return "Core restarting";
    case "stopped":
      return "Core stopped";
  }
}

/** P14b: the indicator's three states (and "checking" before the first measurement). */
export type ConnectionState = "connected" | "no_internet" | "provider" | "unknown";

export function connectionState(s: ConnectionStatus | null | undefined): { state: ConnectionState; label: string; title: string } {
  if (!s) return { state: "unknown", label: "Checking the connection", title: "Cairn has not checked the connection yet." };
  if (s.asleep) return { state: "no_internet", label: "Asleep", title: "The computer is going to sleep; the work goes on when it wakes." };
  if (s.internet === "down") return { state: "no_internet", label: "No internet", title: s.internetWhy ?? "No address Cairn checked answered." };
  const refusing = s.providers.find((p) => p.state === "refuses");
  if (refusing) return { state: "provider", label: `${refusing.label} refuses this network`, title: `The internet works, but ${refusing.label} answered ${refusing.status ?? 403}: it refuses requests from this network. Cairn tries again when the network changes.` };
  const down = s.providers.find((p) => p.state === "unreachable");
  if (down) return { state: "provider", label: `${down.label} not answering`, title: `The internet works, but ${down.label} does not answer from here${down.code ? ` (${down.code})` : ""}. A guess: it is down, or this network blocks it.` };
  if (s.internet === "up" || s.providers.some((p) => p.state === "answers")) return { state: "connected", label: "Connected", title: s.providers.length > 0 ? `Answering from here: ${s.providers.filter((p) => p.state === "answers").map((p) => p.label).join(", ") || "the internet"}.` : "The internet answers." };
  return { state: "unknown", label: "Checking the connection", title: "Cairn has not measured the connection yet." };
}

const CONNECTION_TONE: Record<ConnectionState, string> = { connected: "bg-success", no_internet: "bg-danger", provider: "bg-warning", unknown: "bg-subtle-foreground" };

/**
 * P14b: a standing connection indicator beside "Core running" (Ramin, 2026-11-13): connected, no internet, or the
 * internet up but this provider not answering (or refusing this network). Pushed by the core when it changes; a click
 * checks again now (no model call, no key).
 */
export function ConnectionRow() {
  const bridge = typeof window.cairn === "object" ? window.cairn : undefined;
  const [status, setStatus] = useState<ConnectionStatus | null | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!bridge?.connection) return;
    const stop = bridge.connection.onStatus(setStatus);
    void bridge.connection.get().then((r) => setStatus((s) => s ?? r.status));
    return stop;
  }, [bridge]);
  if (!bridge?.connection) return null;
  const c = connectionState(status);
  const check = async (): Promise<void> => {
    setChecking(true);
    try {
      const r = await bridge.connection.check();
      if (r.status) setStatus(r.status);
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="flex h-7 min-w-0 items-center gap-2 pr-0.5 pl-2 text-[12px] text-muted-foreground" aria-live="polite">
      <span aria-hidden className={cx("size-1.5 shrink-0 rounded-full", CONNECTION_TONE[c.state])} />
      <span className="min-w-0 flex-1 truncate" data-testid="connection-state" data-state={c.state} data-waiting={status?.waiting ?? 0} title={status && status.waiting > 0 ? `${c.title} ${status.waiting === 1 ? "1 session is waiting" : `${status.waiting} sessions are waiting`} for it.` : c.title}>
        {c.label}
      </span>
      <IconButton size="sm" label="Check the connection now" data-testid="connection-check" disabled={checking} onClick={() => void check()}>
        <RefreshCw aria-hidden className={cx("size-3.5", checking && "animate-spin motion-reduce:animate-none")} />
      </IconButton>
    </div>
  );
}
