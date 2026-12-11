import { ArrowUpRight, Download, RefreshCw } from "lucide-react";
import type { UpdateStatus } from "@cairn/protocol";
import { CairnMark } from "../brand/CairnMark";
import { Button } from "../ui/controls";
import { Dialog } from "../ui/dialog";

const PRODUCT = "https://upfork.dev/products/cairn-code";

interface Props {
  open: boolean;
  onClose: () => void;
  status: UpdateStatus | undefined;
  error: string | undefined;
  onCheck: () => void;
  onReveal: () => void;
  onOpenProduct: (url: string) => void;
}

export function About({ open, onClose, status, error, onCheck, onReveal, onOpenProduct }: Props) {
  const state = status?.state;
  const ready = state === "ready";
  const downloading = state === "downloading";
  const busy = state === "checking" || downloading;
  const version = status?.version;
  let message: string;
  switch (state) {
    case "checking": message = "Checking UpFork for a new release…"; break;
    case "current": message = "You’re on the latest version for this build."; break;
    case "downloading": message = `Downloading Cairn Code ${version ?? ""}…`; break;
    case "ready": message = `Cairn Code ${version ?? ""} is ready.`; break;
    case "error": message = version ? `Couldn’t prepare version ${version}. Try again or visit UpFork.` : "Couldn’t reach the update service. Check your connection and try again."; break;
    case "disabled": message = "Updates are available from the Windows release builds."; break;
    default: message = "Cairn checks for new Windows releases on UpFork.";
  }
  return (
    <Dialog open={open} onClose={onClose} title="About Cairn Code" width="sm" testId="about-cairn"
      actions={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="mb-4 flex items-center gap-3">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-xl border bg-card">
          <CairnMark size={26} exclusive={false} />
        </span>
        <div>
          <p className="text-sm font-medium">{status ? `Version ${status.currentVersion}` : "Cairn Code"}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Open-source coding agent by UpFork</p>
        </div>
      </div>
      <div className="rounded-xl border bg-background p-3" data-testid="cairn-update-status" data-state={state}>
        <div role="status" className="text-sm font-medium">{message}</div>
        {downloading && (
          <div className="mt-2 flex items-center gap-2">
            <progress aria-label="Update download progress" className="h-1.5 w-full accent-current" value={status?.progress ?? 0} max={100} />
            <span className="text-xs tabular-nums text-muted-foreground">{status?.progress ?? 0}%</span>
          </div>
        )}
        {ready && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Finish your work and close Cairn before running the downloaded file. For a portable copy, move the new file beside your current executable first to keep using the same data.</p>}
        {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
        <div className="mt-2">
          {ready ? (
            <Button size="sm" variant="secondary" onClick={onReveal}><Download aria-hidden className="size-3.5" /> Show downloaded file</Button>
          ) : (
            <Button size="sm" variant="secondary" onClick={onCheck} disabled={busy || !status || state === "disabled"}>
              <RefreshCw aria-hidden className="size-3.5" /> {state === "error" ? "Try again" : "Check for updates"}
            </Button>
          )}
        </div>
      </div>
      <button type="button" onClick={() => onOpenProduct(PRODUCT)}
        className="mt-3 flex w-full items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2 text-start text-foreground transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring">
        <span>
          <span className="block text-sm font-medium">Cairn Code on UpFork</span>
          <span className="mt-0.5 block text-xs text-muted-foreground">Releases, downloads and product details</span>
        </span>
        <ArrowUpRight aria-hidden className="size-4 shrink-0 text-info" />
      </button>
    </Dialog>
  );
}
