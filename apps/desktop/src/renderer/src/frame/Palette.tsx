import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { cx, useLayer, usePresence, useScrim } from "../ui/presence";
import { blockDirection, persianLetters } from "../lib/bidi";

export interface Command {
  id: string;
  label: string;
  group: string;
  icon?: ReactNode;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

/**
 * The command palette (brief §6.1: "a command palette lists every action"): Ctrl+K opens it over the window; typing
 * filters every action and session; the arrows move, Enter runs, Escape or a press outside closes, and the focus goes
 * back where it was. A combobox with a listbox, as WAI-ARIA describes.
 */
export function Palette({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: Command[] }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const presence = usePresence(open, 120);
  useScrim(open);
  const id = useId();
  const latestClose = useRef(onClose);
  useLayoutEffect(() => {
    latestClose.current = onClose;
  });
  useLayer(open, [panel], () => latestClose.current());

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setQuery("");
      setActive(0);
    }
  }

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const root = document.getElementById("root");
    root?.setAttribute("inert", "");
    input.current?.focus();
    return () => {
      root?.removeAttribute("inert");
      before?.focus?.();
    };
  }, [open]);

  const q = persianLetters(query.trim()).toLowerCase();
  const shown = q === "" ? commands : commands.filter((c) => persianLetters(`${c.label} ${c.group} ${c.keywords ?? ""}`).toLowerCase().includes(q));
  const run = (c: Command | undefined) => {
    if (!c) return;
    latestClose.current();
    // After the palette's focus has gone back, so the command can move the focus itself.
    requestAnimationFrame(() => c.run());
  };
  const moveTo = (i: number) => {
    setActive(i);
    list.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const onKey = (event: KeyboardEvent) => {
    const n = shown.length;
    if (event.key === "ArrowDown") moveTo(n ? (active + 1) % n : 0);
    else if (event.key === "ArrowUp") moveTo(n ? (active - 1 + n) % n : 0);
    else if (event.key === "Enter") run(shown[active]);
    else if (event.key === "Tab") event.preventDefault();
    else return;
    event.preventDefault();
  };

  if (!presence.mounted) return null;
  let lastGroup = "";
  return createPortal(
    <div className={cx("fixed inset-0 z-60 flex justify-center px-4 pt-[12vh]", !open && "pointer-events-none")} inert={!open}>
      {/* Over the whole window, top bar included; main dims the caption buttons' backdrop to match (D-P2b-06). */}
      <div aria-hidden data-state={presence.state} data-anim="fade" className="app-no-drag absolute inset-0 bg-scrim" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        data-testid="palette"
        data-state={presence.state}
        data-anim="pop"
        onAnimationEnd={(e) => e.target === e.currentTarget && presence.onAnimationEnd()}
        className="relative flex h-fit max-h-[min(28rem,70vh)] w-full max-w-xl flex-col overflow-hidden rounded-2xl border bg-card shadow-dialog"
      >
        <div className="relative shrink-0 border-b">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={input}
            value={query}
            dir="auto"
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKey}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
            aria-label="Search actions and sessions"
            placeholder="Search actions and sessions"
            className="h-12 w-full bg-transparent pr-4 pl-11 text-[14px] text-foreground outline-none placeholder:text-subtle-foreground"
          />
        </div>
        <div ref={list} id={`${id}-list`} role="listbox" aria-label="Actions" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {shown.length === 0 && <p className="px-3 py-8 text-center text-[13px] text-muted-foreground">No action matches “{query}”.</p>}
          {shown.map((c, i) => {
            const heading = c.group !== lastGroup ? c.group : undefined;
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {heading && (
                  <div role="presentation" className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium tracking-[0.02em] text-muted-foreground">
                    {heading}
                  </div>
                )}
                <div
                  id={`${id}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  onPointerMove={() => setActive(i)}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => run(c)}
                  className={cx("flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors duration-100", i === active && "bg-accent")}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{c.icon}</span>
                  <span className="min-w-0 flex-1 truncate text-left" dir={blockDirection(c.label)}>
                    {persianLetters(c.label)}
                  </span>
                  {c.shortcut && <kbd aria-hidden className="shrink-0 font-sans text-[11px] text-muted-foreground">{c.shortcut}</kbd>}
                  {i === active && <CornerDownLeft aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
