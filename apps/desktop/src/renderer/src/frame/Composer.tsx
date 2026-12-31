/**
 * The composer (brief §6.1): the message, the folder it works in, the model picker (§6.4), the mode picker (§5.5), the
 * context meter (principle 2), and one quiet line under it: the honest forecast before work starts (principle 5), the
 * model's live speed and the session's cost while it works, or "Continue" after a turn that stopped.
 */
import { ArrowUp, Bot, Check, ChevronDown, ChevronUp, FolderGit2, FolderOpen, GraduationCap, ListPlus, Paperclip, Square, Target, X } from "lucide-react";
import { DraftAttachment } from "./Attachments";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { CheckKind, CheckSpec, HostedCatalogView, MessageAttachment, Mode, OrchestraSetting, QueueWhen } from "@cairn/protocol";
import { forecast } from "../lib/forecast";
import { AUTO, autoChoice, takesMidWork as modelTakesMidWork, contextWords, type PickModel } from "../lib/models";
import { timeRemaining } from "../lib/remaining";
import { CHECK_NAMES, MODE_NAMES, formatCost, formatDuration, sessionCostWords, type QueuedView, type Timeline } from "../lib/timeline";
import { idleStatus } from "../lib/status";
import { Button, ContextMeter, IconButton, Segmented } from "../ui/controls";
import { Dialog } from "../ui/dialog";
import { Menu, PICKER_TRIGGER, Picker, TriggerLabel } from "../ui/menu";
import { cx } from "../ui/presence";
import { notice } from "./voiceSession";
import { Voice } from "./Voice";
import type { ContextSnapshot, LiveStore } from "../live/store";
import { AccountSummary, hostedCatalogStatus, modelOptions } from "./ModelOptions";
import { COLUMN } from "./TimelineRows";
import { OrchestraMenu } from "./Orchestra";
import { KeepAwakeToggle } from "./KeepAwake";
import { PromptProposal } from "./PromptProposal";

export const MODES: { id: Mode; hint: string }[] = [
  { id: "manual", hint: "Asks before every edit and every command" },
  { id: "accept_edits", hint: "Edits files in the folder without asking; commands ask" },
  { id: "plan", hint: "Reads only; the model writes a plan for you to approve" },
  { id: "auto", hint: "Reads, edits and read-only commands run; other commands ask" },
  { id: "bypass", hint: "Asks nothing. The three guards still hold" },
];

export interface ComposerProps {
  /** The open session, or undefined for a new one. */
  timeline: Timeline | undefined;
  sessionId: string | undefined;
  running: boolean;
  /** For a new session: the folder it will open, or null when none is chosen yet. */
  folder: string | null;
  folderLabel: string;
  onPickFolder?: (() => void) | undefined;
  /** P11: for a new session, the searchable environment picker (brief §6.5), in the place of the folder button. */
  environmentPicker?: ReactNode;
  models: PickModel[];
  loadHostedModels?: (refresh: boolean) => Promise<HostedCatalogView>;
  voiceAgents?: { id: string; title: string }[] | undefined;
  onVoiceAgent?: (id: string) => void;
  voiceOffline?: boolean;
  voiceOp?: LiveStore["op"];
  hostedAccountKey?: string;
  accountsLoaded?: boolean;
  favourites: string[];
  onReasoning: (modelId: string, choice: "default" | "low" | "medium" | "high") => void;
  onFavourites: (ids: string[]) => void;
  /** The picker's value: a model ref or "auto". */
  modelValue: string;
  onModel: (value: string) => void;
  mode: Mode;
  onMode: (mode: Mode) => void;
  context: ContextSnapshot | undefined;
  onOpenContext: () => void;
  onSend: (text: string, attachments: MessageAttachment[]) => Promise<void>;
  onRefine?: (text: string) => Promise<string | undefined>;
  followup?: string | undefined;
  effectiveModel?: PickModel | undefined;
  onStop: () => void;
  onContinue?: (() => void) | undefined;
  modelName: (id: string) => string;
  /** While a turn runs, a message is queued instead of sent (principle 6, P8), read when the person chose (Q1, item 28). */
  onQueue?: ((text: string, when: QueueWhen) => void) | undefined;
  onUnqueue?: ((queueId: string) => void) | undefined;
  /** Q1 (item 28): edit a queued message, move it, or change when it is read. */
  onQueueChange?: ((queueId: string, change: { text?: string; when?: QueueWhen; index?: number }) => void) | undefined;
  /** The checks confirmed for the project and the kinds that define done now (P8). */
  done?: { confirmed: CheckSpec[]; kinds: CheckKind[]; onChange: (kinds: CheckKind[]) => void; contractWait: boolean; onContractWait: (on: boolean) => void; checkerAlways: boolean; onCheckerAlways: (on: boolean) => void } | undefined;
  learning: boolean;
  onLearning: (on: boolean) => void;
  /** P14: before a task that could be split, always ask, automatic, or never (brief §10). */
  orchestra?: OrchestraSetting | undefined;
  onOrchestra?: ((v: OrchestraSetting) => void) | undefined;
}

export function followupForTurn(result: { value: string; sessionId: string; modelMessageId: string } | undefined, sessionId: string | undefined, modelMessageId: string | undefined): string | undefined {
  return result && sessionId === result.sessionId && modelMessageId === result.modelMessageId ? result.value : undefined;
}

/**
 * Unsent text survives switching sessions and remounts during the folder dialog (P14, D-P14-06).
 */
const draftText = new Map<string | undefined, string>();
let draftFiles: File[] = [];

function readAttachment(file: File): Promise<MessageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Cairn could not read “${file.name}”. Choose the file again.`));
    reader.onload = () => {
      const encoded = String(reader.result);
      resolve({ name: file.name, data: encoded.slice(encoded.indexOf(",") + 1) });
    };
    reader.readAsDataURL(file);
  });
}

/** "Done when" (brief §5.7): which confirmed checks must pass for a task to be done; a themed menu, one tick per check. */
function DoneMenu({ done }: { done: NonNullable<ComposerProps["done"]> }) {
  const on = new Set(done.kinds);
  // An icon in the toolbar (the folder, model and mode need its width); the words are in its label and on the timeline.
  return (
    <Menu
      label={`Checks that define done: ${done.kinds.length === 0 ? "none" : done.kinds.length === done.confirmed.length ? "all confirmed checks" : done.kinds.map((k) => CHECK_NAMES[k].toLowerCase()).join(", ")}`}
      width={280}
      align="end"
      triggerClassName="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground"
      trigger={<Target aria-hidden className="size-3.5" />}
      items={[
        ...done.confirmed.map((c) => ({
          id: c.kind,
          label: `${CHECK_NAMES[c.kind]}: ${c.command}`,
          icon: on.has(c.kind) ? <Check aria-hidden className="size-3.5" /> : <span aria-hidden className="size-3.5" />,
          onSelect: () => done.onChange(on.has(c.kind) ? done.kinds.filter((k) => k !== c.kind) : done.confirmed.map((x) => x.kind).filter((k) => on.has(k) || k === c.kind)),
        })),
        "separator" as const,
        // SP2: the person's own rule may only add waits (item 20): on, every task's criteria wait for them.
        {
          id: "contract-wait",
          label: "Wait for me to confirm criteria",
          icon: done.contractWait ? <Check aria-hidden className="size-3.5" /> : <span aria-hidden className="size-3.5" />,
          onSelect: () => done.onContractWait(!done.contractWait),
        },
        // SP2 (22.3): a separate checker for every task, not only a large one (stricter only).
        {
          id: "checker-always",
          label: "Check every task separately",
          icon: done.checkerAlways ? <Check aria-hidden className="size-3.5" /> : <span aria-hidden className="size-3.5" />,
          onSelect: () => done.onCheckerAlways(!done.checkerAlways),
        },
      ]}
    />
  );
}

export function Composer(p: ComposerProps) {
  const lastReply = p.timeline?.rows.findLast(row => row.kind === "assistant" && !row.streaming && !row.learning);
  const [text, setTextState] = useState(() => (draftText.get(p.sessionId) ?? ""));
  const [files, setFilesState] = useState(() => p.timeline ? [] : draftFiles);
  const [sending, setSending] = useState(false);
  const sendPending = useRef(false);
  const [sendError, setSendError] = useState("");
  const [refineEnabled, setRefineEnabled] = useState(false);
  const [proposal, setProposal] = useState<string>();
  const [refining, setRefining] = useState(false);
  const [proposalNotes, setProposalNotes] = useState("");
  const refinementRequest = useRef(0);
  const filePicker = useRef<HTMLInputElement>(null);
  const setFiles = (next: File[]) => {
    if (!p.timeline) draftFiles = next;
    setFilesState(next);
    setSendError("");
  };
  const visual = files.some((file) => /^image\//.test(file.type) || file.type === "application/pdf" || /\.(png|jpe?g|gif|webp|pdf)$/i.test(file.name));
  const attachmentWarning = visual && p.effectiveModel && !p.effectiveModel.vision
    ? "This model cannot read images or PDFs. Choose a model that reads images, or remove the image or PDF."
    : "";
  const setText = (t: string) => {
    refinementRequest.current++;
    setProposal(undefined);
    if (t) draftText.set(p.sessionId, t);
    else if (draftText.get(p.sessionId) === text) draftText.delete(p.sessionId);
    setTextState(t);
  };
  useLayoutEffect(() => {
    refinementRequest.current++;
    setProposal(undefined);
    setSendError("");
  }, [p.sessionId, p.modelValue, p.effectiveModel?.id]);
  const [bypassAsk, setBypassAsk] = useState(false);
  // Q1 (item 28): when a message sent while the model works is read; "after this task" unless the person chooses.
  const [when, setWhen] = useState<QueueWhen>("after");
  const sessionModel = p.timeline ? p.models.find((m) => m.id === p.timeline!.modelId) : undefined;
  const takesMidWork = sessionModel ? modelTakesMidWork(sessionModel) : false;
  const area = useRef<HTMLTextAreaElement>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [hosted, setHosted] = useState<HostedCatalogView>();
  const [hostedOwner, setHostedOwner] = useState<string>();
  const visibleHosted = hostedOwner === p.hostedAccountKey && pickerOpen ? hosted : undefined;
  const options = useMemo(() => modelOptions(p.models, visibleHosted), [p.models, visibleHosted]);
  useEffect(() => {
    if (!pickerOpen || !p.loadHostedModels) return;
    let active = true;
    const read = (refresh: boolean) => void p.loadHostedModels!(refresh).then((view) => {
      if (active) { setHosted(view); setHostedOwner(p.hostedAccountKey); }
    }).catch(() => {
      if (active) { setHosted({ status: "unavailable" }); setHostedOwner(p.hostedAccountKey); }
    });
    read(true);
    const timer = setInterval(() => read(false), 20_000);
    return () => { active = false; clearInterval(timer); };
  }, [pickerOpen, p.loadHostedModels, p.hostedAccountKey]);
  useEffect(() => {
    if (!hosted?.catalog) return;
    const expiry = setTimeout(() => setHosted(view => view === hosted ? { status: "stale" } : view), hosted.validForMs ?? 0);
    return () => clearTimeout(expiry);
  }, [hosted]);
  const hostedStatus = hostedCatalogStatus(visibleHosted);
  const favs = useMemo(() => new Set(p.favourites), [p.favourites]);
  const favourites = useMemo(
    () => ({
      has: (id: string) => favs.has(id),
      toggle: (id: string) => p.onFavourites(favs.has(id) ? [...favs].filter((x) => x !== id) : [...favs, id]),
    }),
    // p.onFavourites is stable (the store's method).
    [favs],
  );

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const measure = () => {
      const top = el.scrollTop;
      el.style.height = "";
      el.style.height = `${el.scrollHeight}px`;
      el.scrollTop = top;
    };
    measure();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      const next = el.clientWidth;
      if (next === width || next === 0) return;
      width = next;
      measure();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);
  const noModel = p.models.length === 0;
  const canSend = (text.trim() !== "" || files.length > 0) && !p.running && !sending && !attachmentWarning && !noModel && p.folder !== null;
  const canQueue = text.trim() !== "" && files.length === 0 && p.running && p.onQueue !== undefined;
  const addFiles = (added: File[]) => {
    if (added.length === 0) return;
    const next = [...files, ...added];
    // D-P19-11: five files, 10 MiB in all; the core checks the kind (PDF, image, UTF-8 text up to 256 KiB).
    if (next.length > 5 || next.reduce((sum, file) => sum + file.size, 0) > 10 * 1024 * 1024) {
      setSendError("Choose up to five attachments totaling 10 MiB per message: PDFs, images, or text files up to 256 KiB.");
      return;
    }
    setFiles(next);
  };
  /** A pasted screenshot or copied file arrives as clipboard files; text pastes stay text. */
  const onPaste = (e: React.ClipboardEvent) => {
    const pasted = Array.from(e.clipboardData.files);
    if (pasted.length === 0 || p.running || sending) return;
    e.preventDefault();
    addFiles(pasted.map((file, i) => (file.name && file.name !== "image.png" ? file : new File([file], `pasted-${Date.now()}-${i + 1}.${(file.type.split("/")[1] ?? "png").replace("jpeg", "jpg")}`, { type: file.type }))));
  };
  const [dragging, setDragging] = useState(false);
  const onDrop = (e: React.DragEvent) => {
    setDragging(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length === 0) return;
    e.preventDefault();
    if (!p.running && !sending) addFiles(dropped);
  };
  const send = async () => {
    if (canQueue) {
      p.onQueue!(text.trim(), takesMidWork ? when : "after");
      setWhen("after");
      setText("");
      return;
    }
    if (!canSend || sendPending.current || proposal !== undefined || refining) return;
    if (refineEnabled && p.onRefine && text.trim()) {
      const requestId = ++refinementRequest.current;
      sendPending.current = true;
      setRefining(true);
      setSendError("");
      try {
        const refined = await p.onRefine(text.trim());
        if (requestId !== refinementRequest.current) return;
        setProposal(refined ?? "");
      } catch {
        if (requestId === refinementRequest.current) setProposal("");
      } finally { sendPending.current = false; setRefining(false); }
      return;
    }
    await sendChosen(text.trim() || "Please review the attachments.");
  };
  const sendChosen = async (value: string) => {
    if (sendPending.current) return;
    sendPending.current = true; setSending(true); setSendError("");
    try {
      const attachments = await Promise.all(files.map(readAttachment));
      await p.onSend(value, attachments);
      setProposalNotes(""); setText(""); setFiles([]);
    } catch (error) { setSendError(error instanceof Error ? error.message : "Cairn could not send the message. Try again."); }
    finally { sendPending.current = false; setSending(false); }
  };
  const useRefined = (value: string, notes: string) => void sendChosen(`${value.trim()}${notes.trim() ? `\n\nAdditional user notes: ${notes.trim()}` : ""}`);
  const queue = p.timeline?.queue ?? [];
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !p.running && !sending && !event.nativeEvent.isComposing && event.keyCode !== 229 && text.length === 0 && p.followup) {
      event.preventDefault();
      setText(p.followup);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void send();
    } else if (event.key === "Escape" && p.running) {
      event.preventDefault();
      p.onStop();
    }
  };

  const chosen = p.models.find((m) => m.ref === p.modelValue);
  const auto = p.modelValue === AUTO ? autoChoice(p.models.filter((m) => !p.timeline?.withdrawnModels.has(m.id))) : undefined;
  const modelLabel = p.modelValue === AUTO ? "Auto" : (chosen?.displayName ?? (!p.sessionId && p.accountsLoaded ? "Saved model unavailable" : p.timeline ? p.modelName(p.timeline.modelId) : "Choose a model"));
  // The chip of brief §6.4: the model Cairn chose itself, and why. Shown while Auto's choice is the model in use.
  const autoSelection = p.timeline?.replacement ?? p.timeline?.autoSwitch;
  const autoChip = p.modelValue === AUTO ? (autoSelection?.to === p.timeline?.modelId && autoSelection ? { name: p.modelName(autoSelection.to), reason: autoSelection.reason } : auto ? { name: auto.model.displayName, reason: auto.reason } : undefined) : undefined;

  const model = p.effectiveModel;
  const reasoningUnavailable = model && (!model.thinking || model.thinking === "none" ||
    (model.thinking === "budget" && model.maxOutputTokens <= 1024));
  const reasoningHint = !model ? "Select a model to set its reasoning preference."
    : model.noEffort ? "This model uses its default reasoning setting."
    : reasoningUnavailable ? "Saved for this model. Its provider does not currently support applying a reasoning level."
    : "Reasoning effort for this model. Auto uses the provider’s default.";
  const contextWindow = p.effectiveModel?.contextWindow ?? p.context?.budget;
  const placeholder = text.length === 0 && p.followup ? "" : p.folder === null ? "Open a folder first, then describe a task" : p.running ? "Queue the next message; it is sent when this turn ends" : p.timeline ? "Reply, or describe the next change" : "Describe a change, ask a question, or paste an error";
  const contextSource = p.effectiveModel?.contextWindowSource;
  const used = p.context ? p.context.fixedTokens + p.context.items.filter((i) => i.state === "in" || i.state === "trimmed").reduce((n, i) => n + i.tokens, 0) : 0;

  const contextLabel = contextWindow === undefined ? undefined : [
    `${used.toLocaleString("en-US")} of ${contextWindow.toLocaleString("en-US")} context tokens`,
    ...(contextSource === "default" ? ["Estimated capacity (provider did not list a limit)"] : []),
    ...(p.context && p.context.budget !== contextWindow ? [`Cairn input budget: ${p.context.budget.toLocaleString("en-US")} tokens`] : []),
  ].join(". ");

  return (
    <div className={cx(COLUMN, "pb-3")}>
      {queue.length > 0 && (
        <ol className="mb-1.5 flex flex-col gap-1" aria-label="Queued messages" data-testid="queue">
          {queue.map((q, i) => (
            <QueueItem key={q.queueId} q={q} i={i} label={queueLabel(queue, i)} count={queue.length} onUnqueue={p.onUnqueue} onChange={p.onQueueChange} />
          ))}
        </ol>
      )}
      {p.running && p.onQueue && (
        <div className="mb-1.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[12px] text-muted-foreground" data-testid="queue-when">
          {takesMidWork ? (
            <>
              <span className="shrink-0">Read your message:</span>
              <Segmented<QueueWhen>
                label="When the model reads your message"
                testId="queue-when-choice"
                value={when}
                onChange={setWhen}
                options={[
                  { value: "after", label: "After this task" },
                  { value: "now", label: "Tell it now" },
                  { value: "stop", label: "Stop and read this" },
                ]}
              />
            </>
          ) : (
            <span data-testid="queue-when-held">This model reads a message when its task ends: it does not take one mid-work (its passport says so until Bench measures it).</span>
          )}
        </div>
      )}
      <div
        className={cx("rounded-2xl border bg-card shadow-composer transition-[border-color,box-shadow] duration-150 has-[textarea:focus]:border-ring has-[textarea:focus]:ring-4 has-[textarea:focus]:ring-ring/15", dragging && "border-ring ring-4 ring-ring/15")}
        onDragOver={(e) => {
          if (!Array.from(e.dataTransfer.types).includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        data-testid="composer-box"
      >
        {p.onRefine && !p.running && proposal === undefined && (
          <div className="flex justify-end px-3 pt-2">
            <Button size="sm" variant={refineEnabled ? "primary" : "ghost"} aria-pressed={refineEnabled} disabled={!text.trim() || refining || sending} onClick={() => setRefineEnabled((value) => !value)} data-testid="prompt-refine-toggle">{refineEnabled ? "Refinement on" : "Refine prompt"}</Button>
          </div>
        )}
        <label className="visually-hidden" htmlFor="composer">
          Message
        </label>
        <div className="relative">
        {text.length === 0 && !p.running && !sending && p.followup && (
          <div className="pointer-events-none absolute inset-x-4 top-3 z-10 grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 text-subtle-foreground" aria-hidden="true" dir="ltr">
            <span dir="auto" className="line-clamp-2 text-start text-[14px] leading-[1.55] [overflow-wrap:anywhere]">{p.followup}</span>
            <kbd dir="ltr" className="mt-0.5 whitespace-nowrap rounded border border-border px-1.5 py-0.5 text-[11px] leading-none">Tab to use</kbd>
          </div>
        )}
        <textarea
          id="composer"
          ref={area}
          rows={2}
          value={text}
          readOnly={sending}
          dir="auto"
          onChange={(e) => {
            setText(e.target.value);
          }}
          onKeyDown={onKey}
          onPaste={onPaste}
          placeholder={placeholder}
          className="block max-h-60 w-full resize-none overflow-y-auto bg-transparent px-4 pt-3 pb-1 text-[14px] leading-[1.55] text-foreground outline-none placeholder:text-subtle-foreground focus-visible:outline-none"
        />
        </div>
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-1.5 px-3 py-1" aria-label="Attachments">
            {files.map((file, index) => (
              <DraftAttachment key={index} file={file} disabled={sending} onRemove={() => setFiles(files.filter((_, i) => i !== index))} />
            ))}
          </ul>
        )}
        {(sendError || attachmentWarning || (p.running && files.length > 0)) && (
          <p role="alert" className="px-3 py-1 text-xs text-danger">{sendError || attachmentWarning || "Send attachments when the current turn finishes."}</p>
        )}
        {refining && <p role="status" className="px-3 py-1 text-xs text-muted-foreground">Preparing a prompt for your review…</p>}
        {proposal !== undefined && <div className="p-3"><PromptProposal proposal={proposal} notes={proposalNotes} onNotesChange={setProposalNotes} pending={sending} {...(sendError ? { error: sendError } : {})} onBack={() => { setProposal(undefined); setSendError(""); area.current?.focus(); }} onSendOriginal={() => void sendChosen(text.trim() || "Please review the attachments.")} onUseRefined={useRefined} /></div>}
        {sending && !p.running && <p role="status" className="px-3 py-1 text-xs text-muted-foreground">{p.timeline ? "Sending message…" : "Naming session…"}</p>}
        <div className="flex min-w-0 items-center gap-1 px-2 pb-2">
          <input ref={filePicker} type="file" multiple hidden aria-label="Choose attachments" onChange={(e) => {
            addFiles(Array.from(e.currentTarget.files ?? []));
            e.currentTarget.value = "";
          }} />
          <IconButton size="sm" label="Attach PDFs, images or text files (you can also paste or drop them)" disabled={p.running || sending} onClick={() => filePicker.current?.click()}>
            <Paperclip aria-hidden className="size-4" />
          </IconButton>
          {p.voiceOp && <Voice key={`${p.sessionId}/${p.hostedAccountKey}`} op={p.voiceOp}
            sessionId={p.sessionId} agents={p.voiceAgents} onAgent={p.onVoiceAgent}
            current={p.timeline && notice(p.timeline, p.running)}
            disabled={!!p.voiceOffline || sending || refining || proposal !== undefined}
            canDictate={!p.running && !p.timeline?.waiting && !p.timeline?.stoppedFor && !p.timeline?.rows.some(row => row.kind === "ask" && !row.answered)}
            reply={lastReply?.kind === "assistant" ? lastReply.text : undefined}
            insert={value => {
              setText(text ? `${text}\n${value}` : value);
              area.current?.focus();
            }} />}
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
            {p.environmentPicker ? (
              p.environmentPicker
            ) : p.onPickFolder ? (
              <button type="button" onClick={p.onPickFolder} className={cx(PICKER_TRIGGER, "min-w-[4.5rem] shrink")} data-testid="folder-picker" title={p.folder ?? "Open a folder"}>
                <TriggerLabel icon={p.folder ? <FolderGit2 aria-hidden className="size-3.5" /> : <FolderOpen aria-hidden className="size-3.5" />}>{p.folder ? p.folderLabel : "Open a folder…"}</TriggerLabel>
              </button>
            ) : (
              <span className={cx(PICKER_TRIGGER, "min-w-[4.5rem] shrink hover:bg-transparent hover:text-muted-foreground")} title={p.folder ?? undefined} data-testid="environment-name">
                <FolderGit2 aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 truncate">{p.folderLabel}</span>
              </span>
            )}
            <Picker
              label="Model"
              testId="model-picker"
              value={p.modelValue}
              onChange={p.onModel}
              searchPlaceholder="Search models"
              options={options}
              width={650}
              maxHeight={650}
              spacious
              filters={[{ id: "all", label: "All models" }, { id: "free", label: "Free" }, { id: "subscription", label: "UpFork subscription" }, { id: "own", label: "Your API keys" }]}
              onOpenChange={(open) => { setPickerOpen(open); if (!open) setHosted(undefined); }}
              favourites={favourites}
              emptyGroups={[
                ...(noModel ? [{ group: "Your API keys", text: "Add a provider key and enable models to use them here." }] : []),
                ...(!visibleHosted?.catalog?.models.length ? [{ group: "UpFork subscription", testId: "picker-group-cairn", text: hostedStatus }] : []),
              ]}
              footer={<div className="space-y-1"><AccountSummary view={visibleHosted} /><p role="status">{hostedStatus}</p><p>Key rates in USD per million tokens · Input / output · Ctrl+D to favourite</p></div>}
              trigger={<TriggerLabel icon={p.modelValue === AUTO ? <Bot aria-hidden className="size-3.5" /> : undefined}>{modelLabel}</TriggerLabel>}
              triggerClassName={cx(PICKER_TRIGGER, "min-w-0 shrink max-w-[13rem]")}
            />
            <select aria-label="Reasoning effort" aria-description={reasoningHint} title={reasoningHint}
              className="h-7 shrink-0 rounded-lg bg-transparent px-1 text-xs hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              value={p.effectiveModel?.reasoningChoice ?? "default"} disabled={!p.effectiveModel || p.effectiveModel.noEffort || p.running || sending}
              onChange={event => {
                const value = event.target.value;
                if (p.effectiveModel && (value === "default" || value === "low" || value === "medium" || value === "high")) {
                  p.onReasoning(p.effectiveModel.id, value);
                }
              }}>
              <option value="default">Reasoning · Auto</option>
              {!model?.noEffort && <>
                <option value="low">Low</option>
                {!model?.noMediumEffort && <option value="medium">Medium</option>}
                <option value="high">High</option>
              </>}
            </select>
            {reasoningUnavailable && model.reasoningChoice && model.reasoningChoice !== "default" &&
              <span className="shrink-0 text-xs text-muted-foreground" title={reasoningHint}>Saved only</span>}
            {autoChip && (
              <span title={autoChip.reason} data-testid="auto-chip" className="inline-flex h-6 max-w-[9rem] min-w-[3.5rem] shrink items-center gap-1 rounded-full border border-info/25 bg-info-soft px-2 text-[11.5px] font-medium text-info">
                <span className="min-w-0 truncate">{autoChip.name}</span>
                <span className="visually-hidden">. {autoChip.reason}</span>
              </span>
            )}
            <Picker
              label="Mode"
              testId="mode-picker"
              value={p.mode}
              onChange={(id) => {
                const mode = id as Mode;
                if (mode === "bypass" && p.mode !== "bypass") setBypassAsk(true);
                else p.onMode(mode);
              }}
              searchPlaceholder="Search modes"
              options={MODES.map((m) => ({ id: m.id, label: MODE_NAMES[m.id] ?? m.id, hint: m.hint, testId: `mode-option-${m.id}` }))}
              width={320}
              trigger={<TriggerLabel>{MODE_NAMES[p.mode] ?? p.mode}</TriggerLabel>}
              triggerClassName={cx(PICKER_TRIGGER, "shrink-0", p.mode === "bypass" && "text-warning")}
            />
          </div>
          {p.done && p.done.confirmed.length > 0 && <DoneMenu done={p.done} />}
          {p.orchestra && p.onOrchestra && <OrchestraMenu value={p.orchestra} onChange={p.onOrchestra} />}
          <IconButton
            size="sm"
            label={p.learning ? "Learning mode is on: after each task the model explains what it did. Turn it off" : "Turn on learning mode: after each task the model explains what it did and why"}
            aria-pressed={p.learning}
            onClick={() => p.onLearning(!p.learning)}
            data-testid="learning-toggle"
            className="shrink-0"
          >
            <GraduationCap aria-hidden className="size-3.5" />
          </IconButton>
          <KeepAwakeToggle />
          {contextWindow !== undefined && (
            <button type="button" onClick={p.onOpenContext} className="flex h-7 shrink-0 items-center rounded-lg px-1.5 transition-colors hover:bg-accent" aria-label={`${contextLabel}. Open the context panel`} title={contextLabel} data-testid="context-meter">
              <ContextMeter used={used} total={contextWindow} budget={p.context?.budget} estimated={contextSource === "default"} />
            </button>
          )}
          {p.running && canQueue && (
            <button
              type="button"
              aria-label="Queue this message"
              title="Queue (Enter): sent when this turn ends"
              onClick={send}
              data-testid="queue-button"
              className="ml-1 flex size-8 shrink-0 items-center justify-center rounded-full border border-input bg-card text-foreground transition-colors duration-150 hover:bg-accent"
            >
              <ListPlus aria-hidden className="size-4" />
            </button>
          )}
          {p.running ? (
            <button
              type="button"
              aria-label="Stop"
              title="Stop (Esc)"
              onClick={p.onStop}
              data-testid="stop-button"
              className="ml-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-[opacity,background-color] duration-150 hover:bg-primary/88"
            >
              <Square aria-hidden className="size-3" fill="currentColor" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Send"
              title="Send (Enter)"
              disabled={!canSend}
              onClick={send}
              data-testid="send-button"
              className="ml-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-[opacity,background-color] duration-150 hover:bg-primary/88 disabled:opacity-30"
            >
              <ArrowUp aria-hidden className="size-4" strokeWidth={2.25} />
            </button>
          )}
        </div>
      </div>
      <StatusLine {...p} typing={text.trim() !== ""} used={used} chosen={chosen ?? auto?.model} />
      <Dialog
        open={bypassAsk}
        onClose={() => setBypassAsk(false)}
        title="Switch to Bypass?"
        description="In Bypass, Cairn asks you nothing. Read what that switches off."
        testId="bypass-dialog"
        actions={
          <>
            <Button data-autofocus onClick={() => setBypassAsk(false)}>
              Keep {MODE_NAMES[p.mode]}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setBypassAsk(false);
                p.onMode("bypass");
              }}
            >
              Switch to Bypass
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] font-medium text-muted-foreground">Switched off</p>
        <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-[13px] marker:text-muted-foreground" data-testid="bypass-off">
          <li>Questions before Cairn edits or writes files in this folder.</li>
          <li>Questions before commands. Commands run with your account's full rights; Cairn cannot confine them by reading their text.</li>
          <li>Plan mode's read-only limit.</li>
        </ul>
        <p className="mt-3.5 text-[12.5px] font-medium text-muted-foreground">Still on, in every mode</p>
        <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-[13px] marker:text-muted-foreground" data-testid="bypass-on">
          <li>File tools stay inside the session's folder.</li>
          <li>A backup before every write, so any step can be rewound.</li>
          <li>Wiping a whole disk or a drive root is always refused.</li>
          <li>Other commands that cannot be undone (formatting, partitions, shutdown, registry or credential edits, a push that rewrites history) still ask, with what they would cost. No saved rule covers them.</li>
          <li>A file that looks like credentials is asked about before it is read.</li>
        </ul>
      </Dialog>
    </div>
  );
}

/** Characters ÷ 4 per second over the message streaming now: an estimate, shown with "≈". */
function useLiveSpeed(timeline: Timeline | undefined, running: boolean): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [running]);
  const s = timeline?.streaming;
  if (!running || !s) return undefined;
  const seconds = (Math.max(now, s.lastAt) - s.firstAt) / 1000;
  return seconds >= 0.5 && s.chars >= 20 ? s.chars / 4 / seconds : undefined;
}

/** When a queued message is read, in plain words (item 28). */
export function whenWords(q: Pick<QueuedView, "when" | "held">): string {
  if (q.held) return "When this task ends (this model takes no message mid-work)";
  return q.when === "now" ? "At the model's next step" : q.when === "stop" ? "Stops the current step, read at once" : "When this task ends";
}

/**
 * A queued message's place in plain words: one read mid-work says "Soon" (its line says when); the messages read when the
 * task ends are numbered among themselves, the first "Next" (a "Tell it now" message is read before any of them).
 */
export function queueLabel(queue: readonly Pick<QueuedView, "when" | "held">[], i: number): string {
  const q = queue[i]!;
  if (q.when !== "after" && !q.held) return "Soon";
  const n = queue.slice(0, i).filter((x) => x.when === "after" || x.held).length;
  return n === 0 ? "Next" : `${n + 1}.`;
}

/** One queued message: when it is read, edit, move, remove (item 28). */
function QueueItem({ q, i, label, count, onUnqueue, onChange }: { q: QueuedView; i: number; label: string; count: number; onUnqueue: ComposerProps["onUnqueue"]; onChange: ComposerProps["onQueueChange"] }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(q.text);
  const save = () => {
    const t = draft.trim();
    if (t && t !== q.text) onChange?.(q.queueId, { text: t });
    setEditing(false);
  };
  return (
    <li className="flex min-h-8 min-w-0 items-center gap-2 rounded-xl border bg-card px-3 py-1 text-[12.5px]" data-testid="queue-item" data-when={q.held ? "held" : q.when}>
      <span className="w-8 shrink-0 text-[11px] font-medium text-muted-foreground tabular-nums" data-testid="queue-label">
        {label}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        {editing ? (
          <input
            autoFocus
            value={draft}
            dir="auto"
            aria-label="Edit the queued message"
            data-testid="queue-edit"
            onChange={(e) => setDraft(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              else if (e.key === "Escape") {
                setDraft(q.text);
                setEditing(false);
              }
            }}
            className="h-7 min-w-0 rounded-md border border-input bg-background px-2 text-[12.5px] outline-none focus:border-ring"
          />
        ) : (
          <button type="button" className="min-w-0 truncate text-left" dir="auto" title="Edit" onClick={() => onChange && setEditing(true)} data-testid="queue-text">
            {q.text}
          </button>
        )}
        <span className="truncate text-[11px] text-muted-foreground" data-testid="queue-when-words">
          {whenWords(q)}
        </span>
      </span>
      {onChange && (
        <>
          <IconButton size="sm" label="Read earlier" disabled={i === 0} onClick={() => onChange(q.queueId, { index: i - 1 })}>
            <ChevronUp aria-hidden className="size-3.5" />
          </IconButton>
          <IconButton size="sm" label="Read later" disabled={i === count - 1} onClick={() => onChange(q.queueId, { index: i + 1 })}>
            <ChevronDown aria-hidden className="size-3.5" />
          </IconButton>
        </>
      )}
      {onUnqueue && (
        <IconButton size="sm" label="Remove from the queue" onClick={() => onUnqueue(q.queueId)}>
          <X aria-hidden className="size-3.5" />
        </IconButton>
      )}
    </li>
  );
}

function StatusLine(p: ComposerProps & { typing: boolean; used: number; chosen: PickModel | undefined }) {
  const t = p.timeline;
  const live = useLiveSpeed(t, p.running);
  const speed = live ?? t?.lastSpeed;
  const usage = t?.usage;
  const prices = p.chosen?.prices ?? null;
  const cost = sessionCostWords(usage, prices !== null);
  // Which of the lines below applies: an unfinished turn first, then the forecast while typing, then the last ending.
  const idle = idleStatus(t, p.running, p.typing);
  const parts: string[] = [];
  let tone = "text-muted-foreground";
  let action: { label: string; run: () => void } | undefined;

  const left = p.running && t ? timeRemaining({ tasks: t.tasks, turns: t.turns, queued: t.queue.length, now: Date.now() }) : undefined;
  if (p.running && t?.heldOpen) {
    // SP2: a timing-sensitive check held for the person's choice, or for mains and a quiet machine.
    tone = "text-warning";
    parts.push(t.heldOpen === "ask" ? "A timing-sensitive check is held: choose above whether to wait or run it now." : "Waiting for mains power and a quiet machine to run a timing-sensitive check; Stop ends the wait.");
  } else if (p.running && t?.waiting) {
    tone = "text-warning";
    parts.push(t.waiting.kind === "permission" ? "Waiting for your answer to the question above." : "The model asked you a question above.");
  } else if (p.running && t?.stoppedFor) {
    // Q1: the model went on without the answer, and has now run out of other steps: the work waits for the card.
    tone = "text-warning";
    parts.push("The work has stopped: it waits for your answer to the question card above.");
  } else if (p.running && t?.asks.some((a) => !a.answered && a.going)) {
    parts.push("A question waits for you above; the work goes on with the other steps meanwhile.");
    if (cost) parts.push(cost);
  } else if (p.running) {
    if (live !== undefined && !t?.connection && !t?.retrying) parts.push(`≈ ${Math.round(live)} tokens/s`);
    if (left && !t?.connection && !t?.retrying) parts.push(`≈ ${formatDuration(left.ms)} left (estimate)`);
    if (cost) parts.push(cost);
  } else if (idle === "unfinished") {
    // Ramin, 2026-12-08 (0.1.6): this branch came after the forecast, so a half-typed message hid the one way on.
    tone = "text-warning";
    parts.push("This turn did not finish: Cairn stopped while it ran. Continue it, or send your message and Cairn finishes it first.");
    if (p.onContinue) action = { label: "Continue", run: p.onContinue };
  } else if (idle === "typing" && p.context) {
    const f = forecast({ turns: t?.turns ?? [], nextTokens: p.used, prices });
    const range = (r: [number, number], fmt: (n: number) => string) => (fmt(r[0]) === fmt(r[1]) ? fmt(r[0]) : `${fmt(r[0])}–${fmt(r[1])}`);
    const bits = [`Estimate: the next request sends ≈ ${contextWords(Math.max(1000, f.nextTokens))} tokens${f.nextCost !== undefined ? ` (≈ ${formatCost(f.nextCost, false).replace("≈ ", "")})` : ""}`];
    if (f.steps) bits.push(`${range(f.steps, String)} steps`);
    if (f.timeMs) bits.push(range(f.timeMs, formatDuration));
    if (f.cost) bits.push(range(f.cost, (n) => formatCost(n, false)));
    parts.push(bits.join(" · "));
    parts.push(f.basis);
  } else if (t && (t.lastTurnEnd && t.lastTurnEnd.reason !== "stop")) {
    tone = t.lastTurnEnd.reason === "error" || t.lastTurnEnd.reason === "checks_failed" ? "text-danger" : "text-warning";
    const loopStopped = t.lastTurnEnd.reason === "loop_detected";
    parts.push(loopStopped ? "Work saved. Continue when ready." : t.lastTurnEnd.reason === "cancelled" ? "Stopped." : (t.lastTurnEnd.detail ?? "The turn stopped."));
    if (p.onContinue) action = { label: loopStopped ? "Continue from here" : "Continue", run: p.onContinue };
  } else if (cost || speed !== undefined) {
    if (speed !== undefined) parts.push(`≈ ${Math.round(speed)} tokens/s last reply`);
    if (cost) parts.push(cost);
  } else if (p.models.length === 0) {
    parts.push("No model yet: add a provider key and tick its models to start.");
  }

  return (
    <div className="flex h-7 min-w-0 items-center gap-2 px-2 pt-1 text-[12px]" data-testid="status-line" aria-live="polite">
      <p className={cx("min-w-0 flex-1 truncate", tone)} title={[...parts, ...(left ? [left.basis] : [])].join(" · ")} data-testid="status-text">
        {parts.join(" · ")}
      </p>
      {action && (
        <Button size="sm" variant="secondary" onClick={action.run} data-testid="continue-button">
          {action.label}
        </Button>
      )}
    </div>
  );
}
