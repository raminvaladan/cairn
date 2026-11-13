import "./boot";
import { Archive, Copy, Pencil, Pin, RotateCcw, Trash2 } from "lucide-react";
import { StrictMode, useCallback, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CONTEXT_ITEMS, ENGLISH_SAMPLE, ENVIRONMENTS, MODES, PERSIAN_SAMPLE, SAMPLE_DIFF, makeTranscript } from "./mock/data";
import { Content } from "./ui/content";
import { CairnMark, Wordmark, type MarkMotion } from "./brand/CairnMark";
import { Badge, Button, ContextChip, ContextMeter, IconButton, Kbd, Segmented, StateIcon, StepRow, Tabs } from "./ui/controls";
import { Dialog, ToastProvider, useToast } from "./ui/dialog";
import { DiffBlock } from "./ui/diff-block";
import { Menu, PICKER_TRIGGER, Picker, TriggerLabel } from "./ui/menu";
import { cx } from "./ui/presence";
import { THEME_OPTIONS, useThemeChoice } from "./ui/theme";
import { Transcript } from "./ui/transcript";

const TOKENS = [
  "background",
  "card",
  "muted",
  "accent",
  "border",
  "input",
  "control-border",
  "foreground",
  "muted-foreground",
  "subtle-foreground",
  "primary",
  "ring",
  "success",
  "warning",
  "danger",
  "info",
  "diff-add",
  "diff-del",
];

function Section({ id, title, children, note }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="scroll-mt-4">
      <h2 id={id} className="text-[15px] font-semibold tracking-[-0.01em]">
        {title}
      </h2>
      {note && <p className="mt-0.5 max-w-2xl text-[13px] text-muted-foreground">{note}</p>}
      <div className="mt-3 rounded-2xl border bg-card p-5">{children}</div>
    </section>
  );
}

function Swatch({ name }: { name: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className={cx("size-8 shrink-0 rounded-lg border", `swatch-${name}`)} />
      <span className="min-w-0">
        <span className="block truncate font-mono text-[11.5px]">--{name}</span>
      </span>
    </div>
  );
}

/** Every motion of the mark, what moves, and where the app uses it (docs/DECISIONS.md D-P2b-10). */
const MOTIONS: { state: MarkMotion; title: string; note: string; use: string }[] = [
  { state: "opening", title: "Opening", note: "Once: the stones land one by one", use: "The wordmark, once at launch" },
  { state: "loading", title: "Loading", note: "Loop: every gap breathes open together", use: "Opening a session or the app's data; reconnecting to a provider; the core restarting" },
  { state: "thinking", title: "Thinking", note: "Loop: the top stone rocks on its seat", use: "The model has the request and no word has arrived yet" },
  { state: "working", title: "Working", note: "Loop: one gap at a time, up the stack", use: "Writing an answer, running a tool or a command" },
  { state: "waiting", title: "Waiting for you", note: "Loop: the top stone lifts and hovers", use: "A permission question or a question to you" },
  { state: "done", title: "Done", note: "Once: one press and spring back", use: "A turn or a task finished" },
  { state: "failed", title: "Stopped on an error", note: "Once: the top stone slips and returns", use: "A turn stopped on an error" },
  { state: "empty", title: "Empty screen", note: "Loop: a barely visible sway", use: "A session with no messages yet" },
];

/** One motion in both themes, side by side, with a button that plays it again. */
function MotionSpecimen({ state, title, note, use }: { state: MarkMotion; title: string; note: string; use: string }) {
  const [replay, setReplay] = useState(0);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid={`motion-${state}`}>
      <div className="grid grid-cols-2 overflow-hidden rounded-xl border">
        {(["light", "dark"] as const).map((t) => (
          <div key={t} data-theme={t} className="flex h-28 items-center justify-center bg-background text-foreground">
            <CairnMark size={64} state={state} replay={replay} exclusive={false} />
          </div>
        ))}
      </div>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium">{title}</p>
          <p className="text-[12px] text-muted-foreground">{note}</p>
        </div>
        <Button onClick={() => setReplay((n) => n + 1)} aria-label={`Play ${title} again`}>
          <RotateCcw aria-hidden className="size-3.5" />
          Replay
        </Button>
      </div>
      <p className="text-[12px] text-muted-foreground">
        <span className="text-foreground/90">Used for: </span>
        {use}
      </p>
    </div>
  );
}

function Gallery() {
  const toast = useToast();
  const theme = useThemeChoice();
  const [stripReplay, setStripReplay] = useState(0);
  const [tab, setTab] = useState("one");
  const [openSteps, setOpenSteps] = useState<Set<number>>(() => new Set([1]));
  const [dialog, setDialog] = useState(false);
  const [env, setEnv] = useState(ENVIRONMENTS[0]!.id);
  const [mode, setMode] = useState("edit");
  const [chips, setChips] = useState(CONTEXT_ITEMS.slice(0, 3));
  const events = useMemo(() => makeTranscript(5000), []);
  const renderRow = useCallback(
    (i: number) => {
      const e = events[i]!;
      return (
        <div className="flex h-9 items-center gap-3 border-b px-4 text-[12.5px]">
          <span className="w-12 shrink-0 text-right text-muted-foreground tabular-nums">{i + 1}</span>
          <span className="min-w-0 flex-1 truncate" dir="auto">
            {e.kind === "step" ? `${e.title} ${e.detail}` : e.text.split("\n")[0]}
          </span>
        </div>
      );
    },
    [events],
  );

  return (
    <div className="h-full overflow-y-auto" data-testid="gallery">
      <header className="app-drag sticky top-0 z-20 flex h-11 items-center gap-3 border-b bg-background/85 pl-5 backdrop-blur-lg caption-gap">
        <Wordmark />
        <span className="text-[13px] text-muted-foreground">Component gallery</span>
        <span className="flex-1" />
        <div className="app-no-drag">
          <Segmented label="Theme" options={THEME_OPTIONS} value={theme.choice} onChange={(c) => void theme.setChoice(c)} testId="gallery-theme" />
        </div>
      </header>

      <div className="mx-auto flex max-w-5xl flex-col gap-10 px-6 pt-8 pb-16">
        <Section
          id="logo"
          title="Logo and motion"
          note="The mark is drawn from assets/brand/cairn-mark.svg in the text colour. Eight motions, each moving a different part in a different way; each shown in both themes. Under reduced motion every one is a still mark, and the state is always also said in words."
        >
          <div className="flex flex-wrap items-end gap-6 pb-5" data-testid="logo-sizes">
            {[16, 24, 32, 48, 96].map((size) => (
              <div key={size} className="flex flex-col items-center gap-2">
                <CairnMark size={size} />
                <span className="text-[11.5px] text-muted-foreground tabular-nums">{size} px</span>
              </div>
            ))}
            <span className="flex-1" />
            <div className="flex flex-col items-start gap-2">
              <Wordmark as="span" />
              <span className="text-[11.5px] text-muted-foreground">Wordmark</span>
            </div>
          </div>
          <div className="border-t py-5" data-testid="motion-small">
            <div className="flex items-center gap-3">
              <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
                At 18 px, as in the top bar. Each motion moves a different part in a different way, so they can be told apart without the label.
              </p>
              <Button onClick={() => setStripReplay((n) => n + 1)} aria-label="Play every motion at 18 px again">
                <RotateCcw aria-hidden className="size-3.5" />
                Replay all
              </Button>
            </div>
            <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-y-4" data-testid="motion-strip">
              {MOTIONS.map((m) => (
                <div key={m.state} className="flex flex-col items-center gap-2" data-state={m.state}>
                  <CairnMark size={18} state={m.state} exclusive={false} replay={stripReplay} />
                  <span className="text-center text-[11.5px] text-muted-foreground">{m.title}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(13.5rem,1fr))] gap-5 border-t pt-5">
            {MOTIONS.map((m) => (
              <MotionSpecimen key={m.state} {...m} />
            ))}
          </div>
        </Section>

        <Section id="tokens" title="Colour tokens" note="Every surface and text colour, from styles/app.css. Text pairs are AA in both themes (tests/design-contrast.test.ts).">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3">
            {TOKENS.map((t) => (
              <Swatch key={t} name={t} />
            ))}
          </div>
        </Section>

        <Section id="type" title="Type" note="Geist and Geist Mono, as UpFork; Vazirmatn for Persian. All bundled.">
          <div className="flex flex-col gap-2">
            <p className="text-[20px] font-semibold tracking-[-0.02em]">Session title · 20 semibold</p>
            <p className="text-[15px] font-medium tracking-[-0.01em]">Dialog title · 15 medium</p>
            <p className="text-[14px]">Body text · 14 regular, the transcript and composer</p>
            <p className="text-[13px] text-muted-foreground">Secondary · 13, muted</p>
            <p className="font-mono text-[12.5px]">const mono = &quot;Geist Mono · 12.5&quot;;</p>
            <p dir="rtl" className="font-persian text-[14px] leading-[1.95]">
              متن فارسی با فونت وزیرمتن · ۱۴
            </p>
          </div>
        </Section>

        <Section id="buttons" title="Buttons and marks">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary">Primary</Button>
            <Button>Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Delete</Button>
            <Button disabled>Disabled</Button>
            <Button size="sm">Small</Button>
            <IconButton label="Copy">
              <Copy aria-hidden className="size-4" />
            </IconButton>
            <IconButton label="Pin" aria-pressed>
              <Pin aria-hidden className="size-4" />
            </IconButton>
            <Kbd>Ctrl K</Kbd>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Badge>Draft</Badge>
            <Badge tone="info">Working</Badge>
            <Badge tone="success">Passed</Badge>
            <Badge tone="warning">Waiting for you</Badge>
            <Badge tone="danger">Failed</Badge>
            <span className="ml-2 flex items-center gap-3">
              <StateIcon state="waiting" />
              <StateIcon state="running" />
              <StateIcon state="done" />
              <StateIcon state="failed" />
            </span>
            <span className="ml-2">
              <ContextMeter used={58_400} total={200_000} />
            </span>
            <ContextMeter used={162_000} total={200_000} />
            <ContextMeter used={191_000} total={200_000} />
          </div>
        </Section>

        <Section id="tabs" title="Tabs" note="Arrow keys move between tabs, Home and End jump.">
          <Tabs
            label="Example tabs"
            value={tab}
            onChange={setTab}
            tabs={[
              { id: "one", label: "Changes", count: 2 },
              { id: "two", label: "Context", count: 5 },
              { id: "three", label: "Output" },
            ]}
          >
            <p className="px-1 pt-3 text-[13px] text-muted-foreground">Panel for “{tab}”.</p>
          </Tabs>
        </Section>

        <Section id="chips" title="Context chips" note="Brief §6.2, principle 2: each item's share, pin and drop.">
          <div className="flex flex-wrap gap-1.5">
            {chips.map((c) => (
              <ContextChip
                key={c.id}
                kind={c.kind}
                label={c.label}
                share={c.share}
                pinned={c.pinned}
                onPin={() => setChips((all) => all.map((x) => (x.id === c.id ? { ...x, pinned: !x.pinned } : x)))}
                onDrop={() => setChips((all) => all.filter((x) => x.id !== c.id))}
              />
            ))}
            {chips.length === 0 && (
              <Button size="sm" onClick={() => setChips(CONTEXT_ITEMS.slice(0, 3))}>
                Put them back
              </Button>
            )}
          </div>
        </Section>

        <Section id="steps" title="Step rows" note="Brief §6.2, principle 4: a click anywhere on the row opens it.">
          <div className="max-w-2xl">
            {(
              [
                ["done", "Read file", "src/editor/sync.ts", "0.4 s"],
                ["done", "Run command", "pnpm test src/editor", "6.1 s"],
                ["failed", "Edit file", "src/editor/store.ts", "0.2 s"],
                ["running", "Run command", "pnpm build", "12 s"],
                ["waiting", "Write tests", "", ""],
              ] as const
            ).map(([state, title, detail, duration], i) => (
              <StepRow
                key={i}
                state={state}
                title={title}
                detail={detail || undefined}
                duration={duration || undefined}
                open={openSteps.has(i)}
                onToggle={() =>
                  setOpenSteps((s) => {
                    const n = new Set(s);
                    if (n.has(i)) n.delete(i);
                    else n.add(i);
                    return n;
                  })
                }
              >
                {state !== "waiting" ? <p className="text-[12.5px] text-muted-foreground">Details of step {i + 1}.</p> : undefined}
              </StepRow>
            ))}
          </div>
        </Section>

        <Section id="menus" title="Menus, pickers and dialogs" note="Each closes on Escape and on a press outside; the focus goes back to its trigger.">
          <div className="flex flex-wrap items-center gap-3">
            <Menu
              label="Example menu"
              triggerClassName="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-[13px] font-medium shadow-xs transition-colors hover:bg-accent aria-expanded:bg-accent"
              trigger={<>Actions</>}
              items={[
                { id: "rename", label: "Rename", icon: <Pencil aria-hidden className="size-3.5" />, hint: "F2", onSelect: () => toast("Rename chosen.") },
                { id: "copy", label: "Copy link", icon: <Copy aria-hidden className="size-3.5" />, onSelect: () => toast("Copied.", { tone: "success" }) },
                { id: "archive", label: "Archive", icon: <Archive aria-hidden className="size-3.5" />, disabled: true, onSelect: () => {} },
                "separator",
                { id: "delete", label: "Delete", icon: <Trash2 aria-hidden className="size-3.5" />, danger: true, onSelect: () => setDialog(true) },
              ]}
            />
            <div className="rounded-lg border px-1 py-0.5">
              <Picker
                label="Environment"
                value={env}
                onChange={setEnv}
                prefer="below"
                searchPlaceholder="Search environments"
                options={ENVIRONMENTS.map((e) => ({ id: e.id, label: e.name, hint: e.folders.join(", ") }))}
                trigger={<TriggerLabel>{ENVIRONMENTS.find((e) => e.id === env)?.name}</TriggerLabel>}
                triggerClassName={PICKER_TRIGGER}
              />
              <Picker
                label="Mode"
                value={mode}
                onChange={setMode}
                prefer="below"
                searchPlaceholder="Search modes"
                options={MODES.map((m) => ({ id: m.id, label: m.label, hint: m.hint }))}
                trigger={<TriggerLabel>{MODES.find((m) => m.id === mode)?.label}</TriggerLabel>}
                triggerClassName={PICKER_TRIGGER}
              />
            </div>
            <Button onClick={() => setDialog(true)}>Open a dialog</Button>
            <Button onClick={() => toast("Saved.", { tone: "success" })}>Toast</Button>
            <Button onClick={() => toast("Archived.", { action: { label: "Undo", onClick: () => toast("Restored.") } })}>Toast with action</Button>
            <Button onClick={() => toast("The core is not answering: it is restarting. Cairn retries by itself. Wait a moment.", { tone: "danger" })}>Error toast</Button>
          </div>
          <Dialog
            open={dialog}
            onClose={() => setDialog(false)}
            title="Delete this session?"
            description="Its transcript and changes list go; files on disk stay as they are."
            width="sm"
            actions={
              <>
                <Button onClick={() => setDialog(false)}>Cancel</Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    setDialog(false);
                    toast("Deleted.", { tone: "success" });
                  }}
                >
                  Delete
                </Button>
              </>
            }
          />
        </Section>

        <Section id="diff" title="Diff block" note="Signs and words, not colour alone; long lines scroll inside the block.">
          <DiffBlock path="src/editor/sync.ts" diff={SAMPLE_DIFF} />
        </Section>

        <Section id="transcript" title="Virtualised transcript" note="5,000 rows; only those in view are in the page.">
          <Transcript count={events.length} estimate={36} renderRow={renderRow} rowKey={(i) => events[i]!.id} label="Example transcript" stickToBottom={false} className="h-72 rounded-lg border" />
        </Section>

        <Section id="persian" title="Persian content" note="Brief §6.6: direction per block, Latin and inline code isolated, code blocks left-to-right, lists and tables mirrored.">
          <div className="max-w-3xl" data-testid="persian-page">
            <Content text={PERSIAN_SAMPLE} />
          </div>
        </Section>

        <Section id="english" title="English content">
          <div className="max-w-3xl">
            <Content text={ENGLISH_SAMPLE} />
          </div>
        </Section>
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <ToastProvider>
        <Gallery />
      </ToastProvider>
    </StrictMode>,
  );
