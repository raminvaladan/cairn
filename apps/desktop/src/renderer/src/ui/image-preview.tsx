import { useState } from "react";
import { Dialog } from "./dialog";
import { cx } from "./presence";

export type ImagePreviewState = { src: string } | { error: string };

/** Displays a trusted local raster source or reports why its preview is unavailable. */
export function ImagePreview({ label, state, className }: { label: string; state: ImagePreviewState | undefined; className?: string }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const src = state && "src" in state ? state.src : undefined;
  const isLoaded = src !== undefined && loaded === src;
  const error = state && "error" in state ? state.error : src && failed === src ? "This image could not be displayed." : undefined;
  return (
    <div className={cx("w-28 max-w-full min-w-0", className)}>
      {error ? <p role="status" className="px-1 text-xs text-danger">{error}</p> : (
        <div className="relative grid h-20 place-items-center overflow-hidden rounded-md bg-muted">
          {!isLoaded && <span role="status" className="px-1 text-center text-xs text-muted-foreground">Loading image…</span>}
          {src && (
            <button type="button" className={cx("absolute inset-0 w-full focus-visible:-outline-offset-2", !isLoaded && "invisible")} disabled={!isLoaded}
              aria-label={`View full-size image: ${label}`} onClick={() => setOpen(true)}>
              <img src={src} alt="" draggable={false} onLoad={() => setLoaded(src)} onError={() => setFailed(src)}
                className="block h-full w-full object-contain" />
            </button>
          )}
        </div>
      )}
      <bdi className="mt-1 block truncate px-0.5 text-xs text-muted-foreground" title={label}>{label}</bdi>
      {src && <Dialog open={open && !error} onClose={() => setOpen(false)} title={<bdi className="break-all">{label}</bdi>} width="xl">
        <img src={src} alt={label} draggable={false} className="mx-auto block max-h-[calc(100vh-9rem)] max-w-full object-contain" />
      </Dialog>}
    </div>
  );
}
