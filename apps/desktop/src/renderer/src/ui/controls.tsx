import { Check, ChevronRight, CircleDashed, CirclePause, LoaderCircle, Pin, X } from "lucide-react";
import { useId, useRef, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./presence";
import { Tooltip } from "./tooltip";

// ─── Buttons ─────────────────────────────────────────────────────────────────────────────────────────────────

const VARIANTS = {
  // UpFork's primary: the text colour as a fill, a hairline of light on top, a soft shadow.
  primary:
    "bg-primary text-primary-foreground shadow-[0_1px_2px_rgb(0_0_0/0.12),inset_0_1px_0_rgb(255_255_255/0.08)] hover:bg-primary/88",
  secondary: "border border-input bg-card text-foreground shadow-xs hover:bg-accent",
  ghost: "text-muted-foreground hover:bg-accent hover:text-foreground",
  danger: "border border-danger/35 bg-card text-danger shadow-xs hover:bg-danger-soft",
};
const SIZES = { sm: "h-7 gap-1.5 rounded-lg px-2.5 text-[12.5px]", md: "h-8 gap-1.5 rounded-lg px-3 text-[13px]" };

export function Button({
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  ...rest
}: { variant?: keyof typeof VARIANTS; size?: keyof typeof SIZES } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      data-primary={variant === "primary" || undefined}
      className={cx(
        "inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap transition-[background-color,box-shadow,color] duration-150 disabled:pointer-events-none disabled:opacity-50",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    />
  );
}

/** A square button with only an icon: it must have a label. */
export function IconButton({
  label,
  children,
  className,
  size = "md",
  title,
  tooltipPlacement,
  ...rest
}: { label: string; size?: "sm" | "md"; tooltipPlacement?: "top" | "bottom" | "left" | "right" } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Tooltip content={title ?? label} icon={children} {...(tooltipPlacement ? { placement: tooltipPlacement } : {})}>
    <button
      type="button"
      aria-label={label}
      className={cx(
        "inline-flex shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground disabled:opacity-50",
        size === "sm" ? "size-7" : "size-8",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
    </Tooltip>
  );
}

/** A shortcut hint. Hidden from assistive technology: the control it sits in carries aria-keyshortcuts instead. */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd aria-hidden className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-background px-1 font-sans text-[10.5px] font-medium text-muted-foreground">
      {children}
    </kbd>
  );
}

// ─── Status ─────────────────────────────────────────────────────────────────────────────────────────────────

/** `unfinished`: it was in progress when its turn ended, so it never finished (P8): shown still, never as a spinner. */
export type StepState = "waiting" | "running" | "done" | "failed" | "unfinished";

const STATE_LABEL: Record<StepState, string> = { waiting: "Waiting", running: "In progress", done: "Done", failed: "Failed", unfinished: "Not finished" };

/** A step's state as an icon with a name for assistive technology: never colour alone (brief §6.7). */
export function StateIcon({ state, className }: { state: StepState; className?: string }) {
  const common = cx("size-4 shrink-0", className);
  const label = STATE_LABEL[state];
  switch (state) {
    case "running":
      return <LoaderCircle role="img" aria-label={label} className={cx(common, "animate-spin text-info motion-reduce:animate-none")} />;
    case "done":
      return (
        <span role="img" aria-label={label} className={cx(common, "flex items-center justify-center rounded-full bg-success text-background")}>
          <Check aria-hidden className="size-2.5" strokeWidth={3.5} />
        </span>
      );
    case "failed":
      return (
        <span role="img" aria-label={label} className={cx(common, "flex items-center justify-center rounded-full bg-danger text-background")}>
          <X aria-hidden className="size-2.5" strokeWidth={3.5} />
        </span>
      );
    case "unfinished":
      return <CirclePause role="img" aria-label={label} className={cx(common, "text-warning")} />;
    default:
      return <CircleDashed role="img" aria-label={label} className={cx(common, "text-subtle-foreground")} />;
  }
}

/** A small pill with a dot and a word (UpFork's status badge): the word carries the meaning, the tone helps. */
export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "success" | "warning" | "danger" | "info"; children: ReactNode }) {
  const tones = {
    neutral: "border-border bg-muted text-muted-foreground",
    success: "border-success/25 bg-success-soft text-success",
    warning: "border-warning/30 bg-warning-soft text-warning",
    danger: "border-danger/25 bg-danger-soft text-danger",
    info: "border-info/25 bg-info-soft text-info",
  };
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-[3px] text-[11.5px] leading-none font-medium whitespace-nowrap", tones[tone])}>
      <span aria-hidden className="size-1.5 rounded-full bg-current opacity-80" />
      {children}
    </span>
  );
}

// ─── Tabs ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface TabDef {
  id: string;
  label: string;
  icon?: ReactNode;
  count?: number;
}

/**
 * A tab set (WAI-ARIA tabs): one tab stop for the whole set, the arrow keys move between tabs and select them,
 * Home and End jump. The panel is `role="tabpanel"`, labelled by its tab, and takes the focus with Tab.
 */
export function Tabs({
  label,
  tabs,
  value,
  onChange,
  children,
  className,
  listClassName,
}: {
  label: string;
  tabs: TabDef[];
  value: string;
  onChange: (id: string) => void;
  children: ReactNode;
  className?: string;
  listClassName?: string;
}) {
  const base = useId();
  const list = useRef<HTMLDivElement>(null);
  const index = Math.max(0, tabs.findIndex((t) => t.id === value));
  const go = (i: number) => {
    const tab = tabs[(i + tabs.length) % tabs.length]!;
    onChange(tab.id);
    list.current?.querySelector<HTMLElement>(`[data-tab="${tab.id}"]`)?.focus();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowRight") go(index + 1);
    else if (event.key === "ArrowLeft") go(index - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(tabs.length - 1);
    else return;
    event.preventDefault();
  };
  return (
    <div className={cx("flex min-h-0 flex-col", className)}>
      <div ref={list} role="tablist" aria-label={label} onKeyDown={onKey} className={cx("flex min-w-0 items-center gap-0.5 overflow-x-auto scrollbar-none", listClassName)}>
        {tabs.map((tab) => {
          const selected = tab.id === value;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`${base}-tab-${tab.id}`}
              data-tab={tab.id}
              aria-selected={selected}
              aria-controls={`${base}-panel`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(tab.id)}
              className={cx(
                "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors duration-150",
                selected ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
              )}
            >
              {tab.icon}
              {tab.label}
              {tab.count !== undefined && <span className="text-[11px] tabular-nums text-muted-foreground">{tab.count}</span>}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-tab-${tabs[index]?.id}`} tabIndex={0} className="min-h-0 flex-1 outline-offset-[-2px]">
        {children}
      </div>
    </div>
  );
}

// ─── Context chip (brief §6.2, principle 2) ────────────────────────────────────────────────────────────────

/**
 * A file, lesson or skill in the model's context: its name, its share of the context as a number and a bar, and two
 * actions, pin and drop. The share is written out, so the bar is never the only carrier of the number.
 */
export function ContextChip({
  label,
  kind,
  share,
  pinned,
  onPin,
  onDrop,
  wide = false,
}: {
  label: string;
  kind: string;
  /** Full width, one per row (a list of chips of equal width). */
  wide?: boolean;
  /** 0..1 of the context window. */
  share: number;
  pinned: boolean;
  onPin: () => void;
  onDrop: () => void;
}) {
  const percent = Math.round(share * 1000) / 10;
  return (
    <div role="group" aria-label={`${kind} ${label}, ${percent}% of context${pinned ? ", pinned" : ""}`} className={cx("group inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-lg border bg-card pr-0.5 pl-2 text-[12px] shadow-xs", wide && "w-full")}>
      <span className={cx("text-[10.5px] font-medium tracking-[0.02em] text-muted-foreground uppercase", wide && "w-[4.75rem] shrink-0")}>{kind}</span>
      <span className={cx("min-w-0 truncate font-mono text-[11.5px]", wide && "flex-1")} title={label}>
        {label}
      </span>
      <span aria-hidden className="relative h-1 w-10 shrink-0 overflow-hidden rounded-full bg-input">
        <span className="absolute inset-y-0 left-0 rounded-full bg-muted-foreground" style={{ width: `max(3px, ${Math.min(100, share * 100)}%)` }} />
      </span>
      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{percent}%</span>
      <IconButton size="sm" label={pinned ? `Unpin ${label}` : `Pin ${label}`} aria-pressed={pinned} onClick={onPin} className="size-6">
        {/* Pressed when pinned (aria-pressed draws it filled-in); the icon itself never changes meaning. */}
        <Pin aria-hidden className="size-3" fill={pinned ? "currentColor" : "none"} />
      </IconButton>
      <IconButton size="sm" label={`Drop ${label} from context`} onClick={onDrop} className="size-6">
        <X aria-hidden className="size-3" />
      </IconButton>
    </div>
  );
}

/** The context meter of the composer (brief §6.1): used of total, as a ring and as words. */
export function ContextMeter({ used, total, budget, estimated }: { used: number; total: number; budget?: number | undefined; estimated?: boolean }) {
  const share = Math.min(1, used / (budget ?? total));
  const r = 6;
  const c = 2 * Math.PI * r;
  const tone = share > 0.9 ? "text-danger" : share > 0.75 ? "text-warning" : "text-muted-foreground";
  return (
    <span className={cx("inline-flex items-center gap-1.5 text-[12px] whitespace-nowrap tabular-nums", tone)}>
      <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 -rotate-90">
        <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2" />
        <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${c * share} ${c}`} />
      </svg>
      <span>
        <span className="visually-hidden">Context </span>
        {formatTokens(used)} / {estimated ? "≈" : ""}{formatTokens(total)}
      </span>
    </span>
  );
}

export function formatTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

// ─── Step row (brief §6.2, principle 4) ────────────────────────────────────────────────────────────────────

/**
 * One step of the timeline: state, title, a quiet detail and its duration on one row; a click anywhere on the row
 * (or Enter/Space on it) opens its body. The body grows and shrinks with a grid-row transition, so it never snaps.
 */
export function StepRow({
  state,
  title,
  detail,
  duration,
  open,
  onToggle,
  children,
}: {
  state: StepState;
  title: string;
  detail?: string | undefined;
  duration?: string | undefined;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode | undefined;
}) {
  const bodyId = useId();
  return (
    <div className="rounded-lg">
      <button
        type="button"
        aria-expanded={children ? open : undefined}
        aria-controls={children ? bodyId : undefined}
        onClick={children ? onToggle : undefined}
        className="flex h-8 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 text-left text-[13px] transition-colors duration-150 hover:bg-muted/60"
      >
        <StateIcon state={state} />
        <span className="min-w-0 shrink truncate">{title}</span>
        {detail && <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted-foreground">{detail}</span>}
        {!detail && <span className="flex-1" />}
        {duration && <span className="shrink-0 text-[11.5px] text-muted-foreground tabular-nums">{duration}</span>}
        {children && <ChevronRight aria-hidden className={cx("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-90")} />}
      </button>
      {children && (
        <div id={bodyId} data-open={open || undefined} className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-200 ease-out data-open:grid-rows-[1fr]">
          <div className="min-h-0 overflow-hidden" inert={!open || undefined}>
            <div className="pt-1 pb-2 pl-8">{children}</div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Segmented choice ───────────────────────────────────────────────────────────────────────────────────────

/**
 * A small set of mutually exclusive options as one segmented control (a radio group): arrow keys move and choose,
 * Tab enters on the chosen option. Never a native select (house rules).
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  testId,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | undefined;
  onChange: (value: T) => void;
  testId?: string | undefined;
}) {
  const group = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = options[(index + step + options.length) % options.length];
    if (!next) return;
    onChange(next.value);
    group.current?.querySelector<HTMLElement>(`[data-option="${next.value}"]`)?.focus();
  };
  return (
    <div ref={group} role="radiogroup" aria-label={label} data-testid={testId} className="inline-flex rounded-lg border bg-muted p-0.5">
      {options.map((o, i) => {
        const checked = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked || (value === undefined && i === 0) ? 0 : -1}
            data-option={o.value}
            onClick={() => onChange(o.value)}
            onKeyDown={(e) => move(e, i)}
            className={cx(
              "h-7 rounded-md px-3 text-[12.5px] font-medium transition-colors duration-150",
              checked ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
