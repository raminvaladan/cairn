import { X } from "lucide-react";
import { createContext, use, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { dismissFloatingLayers } from "../lib/layers";
import { cx, useLayer, usePresence, useScrim } from "./presence";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A modal dialog in UpFork's hand (frontend/src/components/dialog.tsx): a title, a line under it, a body and a row
 * of actions. Escape, the close button or a press on the scrim closes it. While it is open the rest of the window is
 * `inert` (not focusable, not clickable, hidden from assistive technology), Tab cycles inside it, the first field or
 * the primary action takes the focus, and the focus goes back where it was when it closes. It rises in and fades out.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  actions,
  note,
  width = "md",
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** The buttons at the bottom; the last is the primary one. Every dialog that asks something ends in a button. */
  actions?: ReactNode;
  /** One line under the buttons that says what each does (P9b's draft dialog). */
  note?: ReactNode;
  /** "xl": a large window whose body lays itself out (ST1's settings: sections at the side, its own scroll). */
  width?: "sm" | "md" | "lg" | "xl";
  testId?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const presence = usePresence(open, 140);
  useScrim(open);
  const titleId = useId();
  const descId = useId();
  const latestClose = useRef(onClose);
  useLayoutEffect(() => {
    latestClose.current = onClose;
  });
  useLayoutEffect(() => {
    if (open) dismissFloatingLayers();
  }, [open]);
  useLayer(open, [panel], () => latestClose.current());

  // Focus in, the rest inert, focus back on close.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const root = document.getElementById("root");
    root?.setAttribute("inert", "");
    const first =
      panel.current?.querySelector<HTMLElement>("[data-autofocus]") ??
      panel.current?.querySelector<HTMLElement>("input, textarea") ??
      panel.current?.querySelector<HTMLElement>("[data-primary]") ??
      panel.current;
    first?.focus();
    return () => {
      root?.removeAttribute("inert");
      before?.focus?.();
    };
  }, [open]);

  const onKeyDown = useCallback((event: KeyboardEvent) => {
    if (event.key !== "Tab" || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }, []);

  if (!presence.mounted) return null;
  return createPortal(
    <div className={cx("fixed inset-0 z-60 flex items-center justify-center p-6", !open && "pointer-events-none")} inert={!open} data-testid={testId}>
      {/* Over the whole window, top bar included; main dims the caption buttons' backdrop to match (D-P2b-06). */}
      <div aria-hidden data-state={presence.state} data-anim="fade" className="app-no-drag absolute inset-0 bg-scrim" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-state={presence.state}
        data-anim="dialog"
        onAnimationEnd={(e) => e.target === e.currentTarget && presence.onAnimationEnd()}
        className={cx(
          "relative flex max-h-[calc(100vh-3rem)] w-full flex-col overflow-hidden rounded-2xl border bg-card shadow-dialog outline-none",
          width === "sm" ? "max-w-sm" : width === "lg" ? "max-w-2xl" : width === "xl" ? "h-[min(46rem,calc(100vh-3rem))] max-w-5xl" : "max-w-lg",
        )}
      >
        <div className="flex shrink-0 items-start gap-3 px-5 pt-4 pb-3">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-[15px] font-medium tracking-[-0.01em]">
              {title}
            </h2>
            {description && (
              <p id={descId} className="mt-0.5 text-[13px] text-pretty text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => latestClose.current()}
            aria-label="Close"
            className="-mt-1 -mr-2 flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
        {children && <div className={width === "xl" ? "flex min-h-0 flex-1 border-t text-[13px]" : "min-h-0 overflow-y-auto overscroll-contain px-5 pb-4 text-[13px]"}>{children}</div>}
        {actions && !note && <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-background/40 px-5 py-3">{actions}</div>}
        {actions && note && (
          <div className="shrink-0 border-t bg-background/40 px-5 py-3">
            <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>
            <p className="mt-2 text-right text-[11.5px] text-pretty text-muted-foreground" data-testid={testId ? `${testId}-note` : undefined}>
              {note}
            </p>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// ─── Toasts ──────────────────────────────────────────────────────────────────────────────────────────────────

type Tone = "neutral" | "success" | "danger";

interface ToastEntry {
  id: number;
  message: string;
  tone: Tone;
  action?: { label: string; onClick: () => void } | undefined;
  closing: boolean;
}

const ToastContext = createContext<(message: string, options?: { tone?: Tone; action?: ToastEntry["action"] }) => void>(() => {});

/** Shows a toast: `const toast = useToast(); toast("Copied")`. */
export function useToast() {
  return use(ToastContext);
}

/**
 * Short notices in the bottom-right corner, newest at the bottom, at most three. Each stays 5 s (8 s with an action),
 * pauses while the pointer is over it or a control in it has the focus, slides in and fades out. Announced through a
 * polite live region (danger: assertive).
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => {
    setToasts((all) => all.map((t) => (t.id === id ? { ...t, closing: true } : t)));
  }, []);
  const remove = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);

  const show = useCallback((message: string, options?: { tone?: Tone; action?: ToastEntry["action"] }) => {
    const id = nextId.current++;
    setToasts((all) => [...all.slice(-2), { id, message, tone: options?.tone ?? "neutral", action: options?.action, closing: false }]);
  }, []);

  return (
    <ToastContext value={show}>
      {children}
      {createPortal(
        <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-70 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
          {toasts.map((t) => (
            <Toast key={t.id} entry={t} onDismiss={() => dismiss(t.id)} onGone={() => remove(t.id)} />
          ))}
        </div>,
        document.body,
      )}
    </ToastContext>
  );
}

function Toast({ entry, onDismiss, onGone }: { entry: ToastEntry; onDismiss: () => void; onGone: () => void }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused || entry.closing) return;
    const timer = window.setTimeout(onDismiss, entry.action ? 8000 : 5000);
    return () => window.clearTimeout(timer);
  }, [paused, entry.closing, entry.action, onDismiss]);
  // If no exit animation fires (reduced motion), remove it anyway.
  useEffect(() => {
    if (!entry.closing) return;
    const timer = window.setTimeout(onGone, 260);
    return () => window.clearTimeout(timer);
  }, [entry.closing, onGone]);

  return (
    <div
      role={entry.tone === "danger" ? "alert" : "status"}
      data-state={entry.closing ? "closed" : "open"}
      data-anim="toast"
      onAnimationEnd={(e) => e.target === e.currentTarget && entry.closing && onGone()}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="pointer-events-auto flex items-center gap-3 rounded-xl border bg-card py-2.5 pr-2 pl-3.5 text-[13px] shadow-pop"
    >
      <span
        aria-hidden
        className={cx("size-1.5 shrink-0 rounded-full", entry.tone === "success" ? "bg-success" : entry.tone === "danger" ? "bg-danger" : "bg-muted-foreground")}
      />
      <p className="min-w-0 flex-1">{entry.message}</p>
      {entry.action && (
        <button
          type="button"
          onClick={() => {
            entry.action?.onClick();
            onDismiss();
          }}
          className="h-7 shrink-0 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors hover:bg-accent"
        >
          {entry.action.label}
        </button>
      )}
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
