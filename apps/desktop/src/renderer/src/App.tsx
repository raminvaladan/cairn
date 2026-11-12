import { useCallback, useEffect, useState } from "react";
import type { CoreStatus, PingResult } from "@cairn/protocol";

/** P1's whole interface: the app's name, the core's state, and a ping. Plain on purpose; P2 brings the design. */
export function App() {
  const [status, setStatus] = useState<CoreStatus | undefined>(undefined);
  const [ping, setPing] = useState<PingResult | undefined>(undefined);
  const [pinging, setPinging] = useState(false);

  const runPing = useCallback(async () => {
    setPinging(true);
    try {
      setPing(await window.cairn.ping());
    } catch (error) {
      setPing({ v: 1, ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      setPinging(false);
    }
  }, []);

  useEffect(() => {
    const stop = window.cairn.onCoreStatus(setStatus);
    void window.cairn.getCoreStatus().then(setStatus);
    return stop;
  }, []);

  // Ping once whenever the core becomes ready (first start and after every restart).
  const readyPid = status?.state === "ready" ? status.core?.pid : undefined;
  useEffect(() => {
    if (readyPid !== undefined) void runPing();
  }, [readyPid, runPing]);

  return (
    <main>
      <h1>Cairn</h1>
      <p>UpFork Cairn · shell</p>
      <dl>
        <dt>Core</dt>
        <dd data-testid="core-state" data-state={status?.state ?? "starting"}>
          {describe(status)}
        </dd>
        <dt>Restarts</dt>
        <dd data-testid="core-restarts">{status?.restarts ?? 0}</dd>
        <dt>Ping</dt>
        <dd data-testid="ping-result" data-ok={ping ? String(ping.ok) : undefined} data-pid={ping?.ok ? ping.core.pid : undefined}>
          {ping === undefined
            ? "Not yet"
            : ping.ok
              ? `Core ${ping.core.version}, process ${ping.core.pid}, ${ping.coreRoundTripMs.toFixed(1)} ms`
              : ping.error}
        </dd>
      </dl>
      <button type="button" onClick={() => void runPing()} disabled={pinging} data-testid="ping-button">
        Ping the core
      </button>
    </main>
  );
}

function describe(status: CoreStatus | undefined): string {
  if (!status) return "Starting";
  switch (status.state) {
    case "ready":
      return `Running (process ${status.core?.pid ?? "?"})`;
    case "starting":
      return "Starting";
    case "restarting":
      return status.detail ?? "The core stopped. Restarting it.";
    case "stopped":
      return "Stopped";
  }
}
