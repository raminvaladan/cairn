import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { CoreStatus, PingResult } from "@cairn/protocol";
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
