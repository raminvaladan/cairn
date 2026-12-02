/**
 * The Browser tab (brief §5.9, P10): the chrome the person uses (back, forward, reload or stop, the address bar), a
 * plain state for a page that failed, the download question, and the page area. The page itself is not in this
 * document: it is a separate native view main lays exactly over the page area, with its own engine session per
 * environment and no bridge (B1, B2). The model drives the same view through its tools; both see the same page.
 *
 * The view is native, so it is always drawn above this page: it steps aside (main hides it) while a dialog, the palette
 * or a drawer covers it, while a failed load is explained here, and whenever this tab is not on screen.
 */
import { ArrowLeft, ArrowRight, Download, Globe, RotateCw, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { BrowserDownloadAsk, BrowserState } from "@cairn/protocol";
import { Button, IconButton } from "../ui/controls";
import { bridge, cx, onScrimChange, scrimCount } from "../ui/presence";
import { CairnMark } from "../brand/CairnMark";
import { hasFloatingLayer, onFloatingLayerChange } from "../lib/layers";
import { useLive } from "../live/store";
import { useToast } from "../ui/dialog";

const NOT_OPENED = (environmentId: string): BrowserState => ({ v: 1, environmentId, opened: false, url: "", title: "", loading: false, canGoBack: false, canGoForward: false, failed: null, notice: null, actor: null });

/** "1.2 MB", "12 KB". */
function size(bytes: number | null): string {
  if (bytes === null) return "size unknown";
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function BrowserTab({ environmentId, active }: { environmentId: string; active: boolean }) {
  const b = bridge()?.browser;
  const store = useLive();
  const toast = useToast();
  const [state, setState] = useState<BrowserState>(() => NOT_OPENED(environmentId));
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  const asks = [...store.browserDownloads.values()].filter((ask) => ask.environmentId === environmentId);
  const [covered, setCovered] = useState(false);
  const area = useRef<HTMLDivElement>(null);

  // The pane's state: read once, then every change main reports for this environment.
  useEffect(() => {
    if (!b) return;
    let live = true;
    setState(NOT_OPENED(environmentId));
    void b.state(environmentId).then((r) => live && r.ok && setState(r.state));
    const offState = b.onState((s) => s.environmentId === environmentId && setState(s));
    return () => {
      live = false;
      offState();
    };
  }, [b, environmentId]);

  useEffect(() => {
    if (!editing) setAddress(state.url === "about:blank" ? "" : state.url);
  }, [state.url, editing]);

  // A native view is above renderer popovers and dialogs, so it steps aside for either kind.
  useLayoutEffect(() => {
    const update = () => {
      const next = scrimCount() > 0 || hasFloatingLayer();
      if (next) b?.hide();
      setCovered(next);
    };
    update();
    const offScrim = onScrimChange(update);
    const offFloating = onFloatingLayerChange(update);
    return () => { offScrim(); offFloating(); };
  }, [b]);

  const visible = active && state.opened && !state.failed && !covered;
  const place = useCallback(() => {
    const el = area.current;
    if (!b || !el) return;
    if (scrimCount() > 0 || hasFloatingLayer()) return;
    const rect = el.getBoundingClientRect();
    const clip = el.closest<HTMLElement>('[role="region"]')?.getBoundingClientRect();
    const left = Math.max(0, rect.left, clip?.left ?? 0);
    const top = Math.max(0, rect.top, clip?.top ?? 0);
    const right = Math.min(document.documentElement.clientWidth, rect.right, clip?.right ?? Infinity);
    const bottom = Math.min(document.documentElement.clientHeight, rect.bottom, clip?.bottom ?? Infinity);
    if (right <= left || bottom <= top) {
      b.hide();
      return;
    }
    b.show(environmentId, { x: left, y: top, width: right - left, height: bottom - top });
  }, [b, environmentId]);

  // A native view sits above the renderer. Hide it before leaving, then update its bounds
  // as the actual page area changes size or scrolls. Its web contents stay alive in main.
  useLayoutEffect(() => {
    if (!b || !visible) return;
    const el = area.current;
    const resizing = new ResizeObserver(place);
    place();
    if (el) resizing.observe(el);
    const scroll = () => place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    return () => {
      resizing.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
      b.hide();
    };
  }, [b, visible, place]);

  const nav = async (action: "go" | "back" | "forward" | "reload" | "stop", url?: string) => {
    const r = await b?.nav(environmentId, action, url);
    if (r?.ok) setState(r.state);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setEditing(false);
    (document.activeElement as HTMLElement | null)?.blur();
    void nav("go", address);
  };
  const answer = (ask: BrowserDownloadAsk, save: boolean) =>
    void store.answerDownload(ask.id, save).catch((error: unknown) =>
      toast(error instanceof Error ? error.message : String(error), { tone: "danger" }));

  return (
    <div className="flex h-full flex-col" data-testid="browser-tab" data-opened={state.opened || undefined}>
      <form onSubmit={submit} className="flex shrink-0 items-center gap-1 border-b px-2 py-1.5" role="toolbar" aria-label="Browser">
        <IconButton size="sm" type="button" label="Back" disabled={!state.canGoBack} onClick={() => void nav("back")}>
          <ArrowLeft aria-hidden className="size-3.5" />
        </IconButton>
        <IconButton size="sm" type="button" label="Forward" disabled={!state.canGoForward} onClick={() => void nav("forward")}>
          <ArrowRight aria-hidden className="size-3.5" />
        </IconButton>
        {state.loading ? (
          <IconButton size="sm" type="button" label="Stop" onClick={() => void nav("stop")} data-testid="browser-stop">
            <X aria-hidden className="size-3.5" />
          </IconButton>
        ) : (
          <IconButton size="sm" type="button" label="Reload" disabled={!state.opened} onClick={() => void nav("reload")} data-testid="browser-reload">
            <RotateCw aria-hidden className="size-3.5" />
          </IconButton>
        )}
        <label className="ml-1 flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-muted px-2.5 focus-within:ring-2 focus-within:ring-ring/60">
          <Globe aria-hidden className="size-3.5 shrink-0 text-subtle-foreground" />
          <span className="sr-only">Address</span>
          <input
            data-testid="browser-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => {
              setEditing(true);
              e.currentTarget.select();
            }}
            onBlur={() => setEditing(false)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setAddress(state.url);
                e.currentTarget.blur();
              }
            }}
            placeholder="localhost:3000"
            spellCheck={false}
            autoComplete="off"
            className="h-full min-w-0 flex-1 bg-transparent font-mono text-[12px] text-foreground outline-none placeholder:text-subtle-foreground"
          />
          {state.loading && (
            <span className="shrink-0 text-muted-foreground" data-testid="browser-loading">
              <CairnMark size={14} state="loading" priority={0} label="Loading" />
            </span>
          )}
        </label>
      </form>
      {(state.notice || state.actor === "model") && (
        <p className="flex min-h-7 shrink-0 items-center gap-1.5 border-b px-3 py-1 text-[12px] text-muted-foreground" data-testid="browser-notice" aria-live="polite">
          <span className="min-w-0 flex-1 truncate" title={state.notice ?? undefined}>
            {state.notice ?? "Cairn is using this page. You can use it too."}
          </span>
        </p>
      )}
      {asks.map((a) => (
        <div key={a.id} className="flex shrink-0 flex-col gap-2 border-b bg-card px-3 py-2.5" data-testid="browser-download" role="alertdialog" aria-label="Download">
          <p className="flex min-w-0 items-start gap-2 text-[12.5px]">
            <Download aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0">
              <span className="font-medium">{a.origin}</span> wants to save <span className="font-mono text-[12px] break-all">{a.filename}</span> ({size(a.bytes)}) to your Downloads folder. Nothing is saved unless you say so.
            </span>
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => answer(a, false)} data-testid="download-refuse">
              Don't save
            </Button>
            <Button size="sm" variant="primary" onClick={() => answer(a, true)} data-testid="download-save">
              Save
            </Button>
          </div>
        </div>
      ))}
      <div ref={area} className={cx("relative min-h-0 flex-1", visible && "bg-background")} data-testid="browser-page">
        {!state.opened && (
          <Centered icon={<Globe aria-hidden className="size-4" />} title="No page open">
            Type an address above, or ask Cairn to check a page it built. Pages open here, apart from the app and from your own browser.
          </Centered>
        )}
        {state.opened && state.failed && (
          <div data-testid="browser-failed">
            <Centered icon={<TriangleAlert aria-hidden className="size-4" />} title="This page didn't load">
              <span className="block font-mono text-[11.5px] break-all">{state.failed.url}</span>
              <span className="mt-1 block">
                {state.failed.description}
                {state.failed.code < 0 ? ` (${state.failed.code})` : ""}
              </span>
              <span className="mt-3 flex justify-center">
                <Button size="sm" onClick={() => void nav("go", state.failed?.url)} data-testid="browser-retry">
                  Try again
                </Button>
              </span>
            </Centered>
          </div>
        )}
      </div>
    </div>
  );
}

function Centered({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 px-8 text-center">
      <span className="flex size-9 items-center justify-center rounded-xl border bg-card text-muted-foreground shadow-xs">{icon}</span>
      <p className="text-[13px] font-medium">{title}</p>
      <div className="max-w-72 text-[12.5px] text-pretty text-muted-foreground">{children}</div>
    </div>
  );
}
