/**
 * A screenshot the browser pane took during a session (P10): on its timeline row and on the proof card. Loaded from
 * the core by hash only when shown; the core gives back only a hash the session's own log names.
 */
import { useEffect, useState } from "react";
import { useLive } from "../live/store";
import { cx } from "../ui/presence";

export function Screenshot({ sessionId, hash, label, className }: { sessionId: string; hash: string; label: string; className?: string }) {
  const store = useLive();
  const [src, setSrc] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  useEffect(() => {
    let live = true;
    store.op({ op: "image", sessionId, hash }).then(
      (r) => live && setSrc(`data:image/png;base64,${r.png}`),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [store, sessionId, hash]);
  if (error) return <p className="text-[12.5px] text-danger">{error}</p>;
  return (
    <figure className={cx("m-0 overflow-hidden rounded-lg border bg-muted", className)} data-testid="screenshot" data-hash={hash}>
      {src ? (
        <img src={src} alt={label} className="block h-auto w-full" draggable={false} />
      ) : (
        <div className="aspect-[4/3] w-full animate-none" aria-label="Loading the screenshot" />
      )}
    </figure>
  );
}
