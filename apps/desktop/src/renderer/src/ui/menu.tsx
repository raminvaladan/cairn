import { Check, ChevronDown, Search, Star } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from "react";
import { FloatingPanel } from "./floating";
import type { Side } from "./floating";
import { cx, useLayer, usePresence } from "./presence";

/** Moves an index through `count` items that may be disabled, wrapping at the ends. */
function step(from: number, delta: number, count: number, disabled: (i: number) => boolean): number {
  if (count === 0) return -1;
  let i = from;
  for (let n = 0; n < count; n++) {
    i = (i + delta + count) % count;
    if (!disabled(i)) return i;
  }
  return from;
}

// ─── Menu: a list of actions ────────────────────────────────────────────────────────────────────────────────

export interface MenuItem {
  id: string;
  label: string;
  icon?: ReactNode;
  /** A shortcut shown on the right, e.g. "Ctrl+K". */
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/**
 * A themed menu of actions (never a native one): its trigger is a button with `aria-haspopup="menu"`. Arrow keys
 * move, Home and End jump, Enter or Space runs an item, typing a letter jumps to an item starting with it, Escape or
 * a press outside closes it and gives the focus back to the trigger. Items are `role="menuitem"`.
 */
export function Menu({
  label,
  trigger,
  items,
  align = "start",
  prefer = "below",
  width = 220,
  triggerClassName,
  openRef,
  triggerTestId,
}: {
  /** What the menu is, for assistive technology ("Session actions"). */
  label: string;
  trigger: ReactNode;
  items: (MenuItem | "separator")[];
  align?: "start" | "end";
  prefer?: Side;
  width?: number;
  triggerClassName?: string;
  /** ST1: set to a function that opens the menu, for a right-click on the row the menu belongs to. */
  openRef?: MutableRefObject<(() => void) | null>;
  triggerTestId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // B1: whether the menu is meant to be open right now, read by the focus move one frame after opening.
  const wanted = useRef(false);
  const presence = usePresence(open, 120);
  const id = useId();
  const actionable = items.filter((i): i is MenuItem => i !== "separator");
  const isDisabled = (i: number) => actionable[i]?.disabled === true;

  const close = (refocus = true) => {
    wanted.current = false;
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useLayer(open, [button, panel], (reason) => close(reason === "escape"), { floating: true });

  const openAt = (index: number) => {
    setActive(index);
    wanted.current = true;
    setOpen(true);
    // Focus moves into the menu once it is drawn, so the arrow keys reach it. B1: only if it is still open then; an
    // Escape before that frame had closed it and given the focus back to the trigger, and moving it into the closing
    // panel lost it (found on NARSIS: design.spec "…close on Escape", the trigger not focused).
    requestAnimationFrame(() => {
      if (wanted.current) panel.current?.focus();
    });
  };

  const run = (index: number) => {
    const item = actionable[index];
    if (!item || item.disabled) return;
    close();
    item.onSelect();
  };

  useLayoutEffect(() => {
    if (!openRef) return;
    openRef.current = () => {
      button.current?.focus();
      openAt(step(-1, 1, actionable.length, isDisabled));
    };
    return () => {
      openRef.current = null;
    };
  });

  const onTriggerKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openAt(step(-1, 1, actionable.length, isDisabled));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openAt(step(0, -1, actionable.length, isDisabled));
    }
  };

  const onMenuKey = (event: KeyboardEvent) => {
    const n = actionable.length;
    if (event.key === "ArrowDown") setActive((a) => step(a, 1, n, isDisabled));
    else if (event.key === "ArrowUp") setActive((a) => step(a < 0 ? 0 : a, -1, n, isDisabled));
    else if (event.key === "Home") setActive(step(-1, 1, n, isDisabled));
    else if (event.key === "End") setActive(step(0, -1, n, isDisabled));
    else if (event.key === "Enter" || event.key === " ") run(active);
    else if (event.key === "Tab") {
      close();
      return;
    }
    else if (event.key.length === 1 && /\S/.test(event.key)) {
      const k = event.key.toLowerCase();
      const from = active;
      for (let s = 1; s <= n; s++) {
        const i = (from + s) % n;
        if (!isDisabled(i) && actionable[i]!.label.toLowerCase().startsWith(k)) {
          setActive(i);
          break;
        }
      }
    } else return;
    event.preventDefault();
  };

  let index = -1;
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        aria-label={label}
        onClick={() => (open ? close() : openAt(-1))}
        onKeyDown={onTriggerKey}
        className={triggerClassName}
        data-testid={triggerTestId}
      >
        {trigger}
      </button>
      {presence.mounted && (
        <FloatingPanel
          anchor={button}
          panelRef={panel}
          minWidth={width}
          align={align}
          prefer={prefer}
          state={presence.state}
          onAnimationEnd={presence.onAnimationEnd}
          id={`${id}-menu`}
          role="menu"
          aria-label={label}
          aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
          tabIndex={-1}
          onKeyDown={onMenuKey}
          className="p-1 outline-none"
        >
          {items.map((item, k) => {
            if (item === "separator") return <div key={`sep-${k}`} role="separator" className="mx-1 my-1 h-px bg-border" />;
            index++;
            const i = index;
            return (
              <div
                key={item.id}
                id={`${id}-${i}`}
                role="menuitem"
                aria-disabled={item.disabled || undefined}
                data-active={i === active || undefined}
                onPointerMove={() => !item.disabled && setActive(i)}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => run(i)}
                className={cx(
                  "flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors duration-100",
                  item.disabled ? "text-subtle-foreground" : item.danger ? "text-danger" : "text-foreground",
                  i === active && !item.disabled && "bg-accent",
                )}
              >
                {item.icon && <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{item.icon}</span>}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.hint && <kbd aria-hidden className="font-sans text-[11px] text-muted-foreground">{item.hint}</kbd>}
              </div>
            );
          })}
        </FloatingPanel>
      )}
    </>
  );
}

// ─── Picker: a searchable choice ────────────────────────────────────────────────────────────────────────────

export interface PickerOption {
  id: string;
  label: string;
  /** A quieter second line. */
  hint?: string | undefined;
  group?: string | undefined;
  icon?: ReactNode | undefined;
  /** Extra content on the right of the row (price, marks). */
  trailing?: ReactNode | undefined;
  /** Extra content under the row (a quota bar). */
  below?: ReactNode | undefined;
  /** Words to search besides the label. */
  keywords?: string | undefined;
  /** False for a row that cannot be a favourite (Auto). */
  favourable?: boolean | undefined;
  /** A test id on the row. */
  testId?: string | undefined;
  disabled?: boolean | undefined;
  filterIds?: string[] | undefined;
}

/**
 * A themed, searchable choice (brief §6.4, §6.5): a trigger in the composer opens a panel with a search field and a
 * grouped list. The field keeps the focus while the arrows move the active row (`aria-activedescendant`); Enter
 * takes it; Escape or a press outside closes. The list is `role="listbox"` and each row `role="option"`.
 */
export function Picker({
  label,
  options,
  value,
  onChange,
  trigger,
  searchPlaceholder = "Search",
  width = 320,
  align = "start",
  prefer = "above",
  footer,
  triggerClassName,
  testId,
  emptyGroups,
  favourites,
  filters,
  maxHeight = 440,
  spacious = false,
  onOpenChange,
}: {
  label: string;
  options: PickerOption[];
  value: string;
  onChange: (id: string) => void;
  trigger: ReactNode;
  searchPlaceholder?: string;
  width?: number;
  align?: "start" | "end";
  prefer?: "below" | "above";
  footer?: ReactNode;
  triggerClassName?: string;
  testId?: string;
  /** Groups shown with a line saying why they are empty (brief §6.4: Cairn and Community before their phases). */
  emptyGroups?: { group: string; text: string; testId?: string }[];
  /** Favourites: a star on each row, Ctrl+D on the active one; favourites are listed first. */
  favourites?: { has: (id: string) => boolean; toggle: (id: string) => void };
  filters?: { id: string; label: string }[];
  maxHeight?: number;
  spacious?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [filter, setFilter] = useState("all");
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const presence = usePresence(open, 120);
  const id = useId();

  const q = query.trim().toLowerCase();
  const matching = options.filter((o) => (filter === "all" || o.filterIds?.includes(filter)) && (q === "" || `${o.label} ${o.hint ?? ""} ${o.keywords ?? ""} ${o.group ?? ""}`.toLowerCase().includes(q)));
  // Favourites first, in a group of their own (Auto, which has no group, stays on top).
  const shown = favourites
    ? [
        ...matching.filter((o) => !o.group),
        ...matching.filter((o) => o.group && favourites.has(o.id)).map((o) => ({ ...o, group: spacious ? `Favourites · ${o.group}` : "Favourites" })),
        ...matching.filter((o) => o.group && !favourites.has(o.id)),
      ]
    : matching;

  const close = (refocus = true) => {
    setOpen(false);
    onOpenChange?.(false);
    if (refocus) button.current?.focus();
  };
  useLayer(open, [button, panel], (reason) => close(reason === "escape"), { floating: true });

  const show = () => {
    setQuery("");
    setFilter("all");
    setActive(Math.max(0, options.findIndex((o) => o.id === value)));
    setOpen(true);
    onOpenChange?.(true);
  };
  const choose = (option: PickerOption | undefined) => {
    if (!option || option.disabled) return;
    onChange(option.id);
    close();
  };
  const moveTo = (i: number) => {
    setActive(i);
    list.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
  };
  const onSearchKey = (event: KeyboardEvent) => {
    const n = shown.length;
    if (event.key === "ArrowDown") moveTo(n ? (active + 1) % n : 0);
    else if (event.key === "ArrowUp") moveTo(n ? (active - 1 + n) % n : 0);
    else if (event.key === "Home" && event.ctrlKey) moveTo(0);
    else if (event.key === "End" && event.ctrlKey) moveTo(Math.max(0, n - 1));
    else if (event.key === "Enter") choose(shown[active]);
    else if (favourites && event.key.toLowerCase() === "d" && event.ctrlKey && shown[active] && shown[active].favourable !== false) favourites.toggle(shown[active].id);
    else if (event.key === "Tab" && !filters) close(false);
    else return;
    if (event.key !== "Tab" || !filters) event.preventDefault();
  };

  let lastGroup: string | undefined;
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        data-testid={testId}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            show();
          }
        }}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {presence.mounted && (
        <FloatingPanel
          anchor={button}
          panelRef={panel}
          minWidth={width}
          align={align}
          prefer={prefer}
          maxHeight={maxHeight}
          state={presence.state}
          onAnimationEnd={presence.onAnimationEnd}
          role="dialog"
          aria-label={label}
        >
          <div className="relative shrink-0 border-b">
            <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKey}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              role="combobox"
              aria-expanded="true"
              aria-controls={`${id}-list`}
              aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
              className="h-10 w-full bg-transparent pr-3 pl-8 text-[13px] text-foreground outline-none placeholder:text-subtle-foreground"
            />
          </div>
          {filters && <div className="flex shrink-0 flex-wrap gap-1 border-b p-2" role="group" aria-label="Filter models">
            {filters.map((f) => <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => { setFilter(f.id); setActive(0); }} className={cx("rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-accent", filter === f.id && "border-info/40 bg-info-soft text-info")}>{f.label}</button>)}
          </div>}
          <div ref={list} id={`${id}-list`} role="listbox" aria-label={label} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
            {shown.length === 0 && <p className="px-3 py-6 text-center text-[13px] text-muted-foreground">{query ? `Nothing matches “${query}”.` : "No models match this filter."}</p>}
            {shown.map((option, i) => {
              const heading = option.group && option.group !== lastGroup ? option.group : undefined;
              lastGroup = option.group;
              const selected = option.id === value;
              return (
                <div key={option.id}>
                  {heading && (
                    <div role="presentation" className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium tracking-[0.02em] text-muted-foreground">
                      {heading}
                    </div>
                  )}
                  <div
                    id={`${id}-${i}`}
                    data-index={i}
                    data-testid={option.testId}
                    role="option"
                    aria-selected={selected}
                    aria-disabled={option.disabled || undefined}
                    onPointerMove={() => setActive(i)}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => choose(option)}
                    className={cx("rounded-lg px-2.5 py-2 transition-colors duration-100", spacious && "border border-transparent px-3 py-3", i === active && "bg-accent", option.disabled && "cursor-default")}
                  >
                    <div className="flex items-center gap-2.5">
                      {option.icon && <span className={cx("flex size-4 shrink-0 items-center justify-center text-muted-foreground", spacious && "size-9 rounded-lg border bg-background")}>{option.icon}</span>}
                      <span className="min-w-0 flex-1">
                        <span className={cx("block truncate text-[13px]", spacious && "text-sm font-medium", selected && "font-medium")}>{option.label}</span>
                        {option.hint && <span className={cx("block truncate text-xs text-muted-foreground", spacious && "whitespace-normal break-words leading-relaxed")}>{option.hint}</span>}
                      </span>
                      {option.trailing}
                      {favourites && option.favourable !== false && (
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={favourites.has(option.id) ? `Remove ${option.label} from favourites` : `Add ${option.label} to favourites`}
                          aria-pressed={favourites.has(option.id)}
                          title={favourites.has(option.id) ? "Remove from favourites (Ctrl+D)" : "Add to favourites (Ctrl+D)"}
                          onClick={(e) => {
                            e.stopPropagation();
                            favourites.toggle(option.id);
                          }}
                          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground aria-pressed:text-warning"
                        >
                          <Star aria-hidden className="size-3.5" fill={favourites.has(option.id) ? "currentColor" : "none"} />
                        </button>
                      )}
                      <Check aria-hidden className={cx("size-4 shrink-0", selected ? "text-foreground" : "invisible")} strokeWidth={2.5} />
                    </div>
                    {option.below}
                  </div>
                </div>
              );
            })}
            {q === "" && filter === "all" &&
              emptyGroups?.map((g) => (
                <div key={g.group} role="presentation" data-testid={g.testId ?? `picker-group-${g.group.toLowerCase()}`}>
                  <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium tracking-[0.02em] text-muted-foreground">{g.group}</div>
                  <p className="px-2.5 pb-2 text-[12px] text-subtle-foreground">{g.text}</p>
                </div>
              ))}
          </div>
          {footer && <div className="shrink-0 border-t px-3 py-2 text-xs text-muted-foreground">{footer}</div>}
        </FloatingPanel>
      )}
    </>
  );
}

/** The look of a composer control that opens a picker: a quiet pill that shows its choice. */
export const PICKER_TRIGGER =
  "inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground";

export function TriggerLabel({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <>
      {icon && <span className="flex size-3.5 shrink-0 items-center justify-center">{icon}</span>}
      <span className="min-w-0 truncate">{children}</span>
      <ChevronDown aria-hidden className="size-3 shrink-0 opacity-70" />
    </>
  );
}
