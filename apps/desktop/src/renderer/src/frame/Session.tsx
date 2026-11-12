import { ArrowUp, Bot, Eye, Globe, ListChecks, Paperclip, Wrench } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CairnMark } from "../brand/CairnMark";
import { blockDirection } from "../lib/bidi";
import { ENVIRONMENTS, MODELS, MODES, TASKS, type TranscriptEvent } from "../mock/data";
import { Content } from "../ui/content";
import { ContextMeter, IconButton, StateIcon, StepRow } from "../ui/controls";
import { useToast } from "../ui/dialog";
import { PICKER_TRIGGER, Picker, TriggerLabel, type PickerOption } from "../ui/menu";
import { cx } from "../ui/presence";
import { Transcript } from "../ui/transcript";

const COLUMN = "mx-auto w-full max-w-[46rem] px-6";

function EventRow({ event, open, onToggle }: { event: TranscriptEvent; open: boolean; onToggle: () => void }) {
  if (event.kind === "user") {
    const dir = blockDirection(event.text);
    return (
      <div className={cx(COLUMN, "flex pt-5 pb-2", dir === "rtl" ? "justify-start" : "justify-end")} dir={dir}>
        <div className="max-w-[85%] rounded-2xl bg-muted px-3.5 py-2">
          <Content text={event.text} />
        </div>
      </div>
    );
  }
  if (event.kind === "assistant") {
    return (
      <div className={cx(COLUMN, "py-2")}>
        <Content text={event.text} />
      </div>
    );
  }
  return (
    <div className={cx(COLUMN, "py-px")}>
      <StepRow state={event.state} title={event.title} detail={event.detail} duration={event.duration} open={open} onToggle={onToggle}>
        {event.output ? (
          <pre dir="ltr" className="overflow-x-auto rounded-lg border bg-muted px-3 py-2 font-mono text-[11.5px] leading-[1.6] text-muted-foreground">
            {event.output}
          </pre>
        ) : (
          <p className="text-[12.5px] text-muted-foreground">
            {event.title} <span className="font-mono">{event.detail}</span> finished in {event.duration}.
          </p>
        )}
      </StepRow>
    </div>
  );
}

/** The task list under the latest message (brief §6.3): one line folded, the steps with state and time unfolded. */
function TaskStrip() {
  const [open, setOpen] = useState(false);
  const done = TASKS.filter((t) => t.state === "done").length;
  const current = TASKS.find((t) => t.state === "running");
  return (
    <div className={cx(COLUMN, "pb-2")}>
      <div className="rounded-xl border bg-card">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex h-9 w-full min-w-0 items-center gap-2.5 rounded-xl px-3 text-left text-[12.5px] transition-colors hover:bg-muted/50"
        >
          <ListChecks aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-medium">Tasks</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {done} of {TASKS.length}
          </span>
          {current && <span className="min-w-0 flex-1 truncate text-muted-foreground">· {current.title}</span>}
          {current?.elapsed && <span className="shrink-0 text-muted-foreground tabular-nums">{current.elapsed}</span>}
        </button>
        <div data-open={open || undefined} className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-200 ease-out data-open:grid-rows-[1fr]">
          <ol className="min-h-0 overflow-hidden" inert={!open || undefined}>
            {TASKS.map((t) => (
              <li key={t.title} className="flex h-8 items-center gap-2.5 px-3 text-[12.5px] first:border-t">
                <StateIcon state={t.state} />
                <span className={cx("min-w-0 flex-1 truncate", t.state === "waiting" && "text-muted-foreground")}>{t.title}</span>
                {t.elapsed && <span className="shrink-0 text-muted-foreground tabular-nums">{t.elapsed}</span>}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

const MARK_ICON = { tools: Wrench, vision: Eye, search: Globe } as const;

function modelOptions(): PickerOption[] {
  return MODELS.map((m) => ({
    id: m.id,
    label: m.name,
    group: m.group === "Auto" ? undefined : m.group,
    icon: m.id === "auto" ? <Bot aria-hidden className="size-4" /> : undefined,
    hint: m.id === "auto" ? m.tier : [m.tier, m.context && `${m.context} context`, m.price].filter(Boolean).join(" · "),
    keywords: m.marks.join(" "),
    trailing: (
      <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
        {m.marks.map((mark) => {
          const Icon = MARK_ICON[mark];
          return <Icon key={mark} role="img" aria-label={mark} className="size-3.5" />;
        })}
      </span>
    ),
    below:
      m.quota !== undefined ? (
        <span className="mt-1.5 flex items-center gap-2 pl-0 text-[11px] text-muted-foreground">
          <span aria-hidden className="relative h-1 flex-1 overflow-hidden rounded-full bg-muted">
            <span className={cx("absolute inset-y-0 left-0 rounded-full", m.quota > 0.85 ? "bg-warning" : "bg-muted-foreground")} style={{ width: `${m.quota * 100}%` }} />
          </span>
          <span className="tabular-nums">{Math.round(m.quota * 100)}% of quota used</span>
        </span>
      ) : undefined,
  }));
}

/** The composer (brief §6.1): the message, the environment, model and mode pickers, the context meter. */
function Composer({ onSend }: { onSend: (text: string) => void }) {
  const [text, setText] = useState("");
  const [env, setEnv] = useState(ENVIRONMENTS[0]!.id);
  const [model, setModel] = useState("auto");
  const [mode, setMode] = useState("edit");
  const area = useRef<HTMLTextAreaElement>(null);
  const toast = useToast();
  const models = useMemo(modelOptions, []);

  const grow = () => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  };
  const send = () => {
    const value = text.trim();
    if (!value) return;
    onSend(value);
    setText("");
    requestAnimationFrame(grow);
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };
  const envName = ENVIRONMENTS.find((e) => e.id === env)?.name ?? "";
  const modelName = MODELS.find((m) => m.id === model)?.name ?? "";
  const modeName = MODES.find((m) => m.id === mode)?.label ?? "";
  return (
    <div className={cx(COLUMN, "pb-4")}>
      <div className="rounded-2xl border bg-card shadow-composer transition-[border-color,box-shadow] duration-150 has-[textarea:focus]:border-ring has-[textarea:focus]:ring-4 has-[textarea:focus]:ring-ring/15">
        <label className="visually-hidden" htmlFor="composer">
          Message
        </label>
        <textarea
          id="composer"
          ref={area}
          rows={2}
          value={text}
          dir="auto"
          onChange={(e) => {
            setText(e.target.value);
            grow();
          }}
          onKeyDown={onKey}
          placeholder="Describe a change, ask a question, or paste an error"
          className="block max-h-60 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[14px] leading-[1.55] text-foreground outline-none placeholder:text-subtle-foreground focus-visible:outline-none"
        />
        <div className="flex min-w-0 items-center gap-1 px-2 pb-2">
          <IconButton size="sm" label="Attach a file" onClick={() => toast("Attaching files is not built yet.")}>
            <Paperclip aria-hidden className="size-3.5" />
          </IconButton>
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
            <Picker
              label="Environment"
              testId="environment-picker"
              value={env}
              onChange={setEnv}
              searchPlaceholder="Search environments"
              options={ENVIRONMENTS.map((e) => ({ id: e.id, label: e.name, hint: `${e.runsIn} · ${e.folders.join(", ")}` }))}
              footer="Environments run on this computer in this release."
              trigger={<TriggerLabel>{envName}</TriggerLabel>}
              triggerClassName={PICKER_TRIGGER}
            />
            <Picker
              label="Model"
              testId="model-picker"
              value={model}
              onChange={setModel}
              searchPlaceholder="Search models"
              options={models}
              width={360}
              footer={
                "Prices per million tokens, input / output. Example models only."
              }
              trigger={<TriggerLabel icon={model === "auto" ? <Bot aria-hidden className="size-3.5" /> : undefined}>{modelName}</TriggerLabel>}
              triggerClassName={PICKER_TRIGGER}
            />
            <Picker
              label="Mode"
              testId="mode-picker"
              value={mode}
              onChange={setMode}
              searchPlaceholder="Search modes"
              options={MODES.map((m) => ({ id: m.id, label: m.label, hint: m.hint }))}
              width={300}
              trigger={<TriggerLabel>{modeName}</TriggerLabel>}
              triggerClassName={PICKER_TRIGGER}
            />
          </div>
          <ContextMeter used={58_400} total={200_000} />
          <button
            type="button"
            aria-label="Send"
            title="Send (Enter)"
            disabled={text.trim() === ""}
            onClick={send}
            className="ml-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-[opacity,background-color] duration-150 hover:bg-primary/88 disabled:opacity-30"
          >
            <ArrowUp aria-hidden className="size-4" strokeWidth={2.25} />
          </button>
        </div>
      </div>
    </div>
  );
}

/** A session with no messages yet: the mark, barely swaying, and one line on how to start. */
function EmptySession() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 pb-10 text-center" data-testid="session-empty">
      <CairnMark size={56} state="empty" />
      <div>
        <p className="text-[15px] font-medium tracking-[-0.01em]">Nothing here yet</p>
        <p className="mt-1 text-[13px] text-muted-foreground">Describe a task below to start.</p>
      </div>
    </div>
  );
}

/** The centre of the frame: the session's transcript, its task list and the composer. */
export function Session({ events, onSend }: { events: TranscriptEvent[]; onSend: (text: string) => void }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = useCallback((id: string) => {
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const renderRow = useCallback((i: number) => {
    const event = events[i]!;
    return <EventRow event={event} open={open.has(event.id)} onToggle={() => toggle(event.id)} />;
  }, [events, open, toggle]);
  const rowKey = useCallback((i: number) => events[i]!.id, [events]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col" data-region="transcript">
        {events.length === 0 ? (
          <EmptySession />
        ) : (
          <Transcript count={events.length} renderRow={renderRow} rowKey={rowKey} label="Transcript" className="fade-bottom flex-1 pb-4 [--fade:20px]" />
        )}
      </div>
      {events.length > 0 && <TaskStrip />}
      <div data-region="composer">
        <Composer onSend={onSend} />
      </div>
    </div>
  );
}
