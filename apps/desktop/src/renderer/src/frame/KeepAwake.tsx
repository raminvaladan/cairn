import { Coffee, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ConnectionStatus, PowerState } from "@cairn/protocol";
import { dismissKey, useDismissed } from "../lib/dismissed";
import { IconButton } from "../ui/controls";
import { NoticeParts } from "../ui/notice";
import { cx } from "../ui/presence";

/**
 * P14b: "Keep this computer awake until the task ends", where a task starts (off by default). Main holds it only while
 * a task runs and only on mains power; the label says which applies now.
 */
export function KeepAwakeToggle() {
  const bridge = typeof window.cairn === "object" ? window.cairn : undefined;
  const [state, setState] = useState<PowerState | undefined>(undefined);
  useEffect(() => {
    if (!bridge?.power) return;
    const stop = bridge.power.onState(setState);
    void bridge.power.get().then(setState);
    return stop;
  }, [bridge]);
  if (!bridge?.power || !state) return null;
  const label = state.keepAwake
    ? state.onBattery
      ? "Keep this computer awake until the task ends: on, but not now (on battery; it holds on mains power only). Turn it off"
      : `Keep this computer awake until the task ends: on${state.holding ? ", holding now" : ""}. Turn it off`
    : "Keep this computer awake until the task ends (off; mains power only)";
  return (
    <IconButton
      size="sm"
      label={label}
      aria-pressed={state.keepAwake}
      onClick={() => void bridge.power.set(!state.keepAwake).then(setState)}
      data-testid="keep-awake-toggle"
      data-holding={String(state.holding)}
      className={cx("shrink-0", state.keepAwake && "text-foreground")}
    >
      <Coffee aria-hidden className="size-3.5" />
    </IconButton>
  );
}

/**
 * P14b: before a long task, a sign-in known to end soon is said (the hook for UpFork's sign-in, P9; a provider key has
 * no known end, so this shows nothing today).
 */
export function SignInEndsSoon({ status, withinMs = 2 * 3_600_000 }: { status: ConnectionStatus | null | undefined; withinMs?: number }) {
  const now = Date.now();
  const soon = status?.providers.find((p) => p.signInEndsAt !== undefined && p.signInEndsAt - now < withinMs);
  const [hidden, hide] = useDismissed(dismissKey("signin-ends", String(soon?.signInEndsAt ?? "")));
  if (!soon || soon.signInEndsAt === undefined || hidden) return null;
  const mins = Math.max(0, Math.round((soon.signInEndsAt - now) / 60_000));
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-warning/30 bg-warning-soft px-3 py-2.5 text-[12.5px]" data-testid="sign-in-ends-soon" role="status">
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground">Your sign-in to {soon.label} ends in about {mins} min.</p>
        <NoticeParts
          notice={{
            what: "",
            doing: "If a task is running then, Cairn pauses it at that point and keeps everything; it goes on after you sign in again.",
            can: "Sign in again now before a long task, or let it pause and sign in when you are back.",
          }}
        />
      </div>
      <IconButton label="Hide this notice" size="sm" data-testid="signin-ends-hide" onClick={hide}>
        <X aria-hidden className="size-3.5" />
      </IconButton>
    </div>
  );
}

/** {@link SignInEndsSoon} with the connection status it listens to itself. */
export function SignInEndsSoonLive() {
  const bridge = typeof window.cairn === "object" ? window.cairn : undefined;
  const [status, setStatus] = useState<ConnectionStatus | null | undefined>(undefined);
  useEffect(() => {
    if (!bridge?.connection) return;
    const stop = bridge.connection.onStatus(setStatus);
    void bridge.connection.get().then((r) => setStatus((s) => s ?? r.status));
    return stop;
  }, [bridge]);
  return <SignInEndsSoon status={status} />;
}
