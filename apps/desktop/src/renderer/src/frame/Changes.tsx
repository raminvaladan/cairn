/**
 * The Changes tab (brief §6.1, P8): every file the session changed, as one diff per file from before the session to
 * now (across all its steps), read from the core. Each file and each hunk can be reverted to how it was before the
 * session (asked first; a backup of the current version is kept, so a revert can itself be rewound). A line's number
 * opens a comment on it, which the model reads in its next request with the file and the line.
 */
import { ChevronRight, MessageSquarePlus, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { FileChange, HunkView } from "@cairn/protocol";
import { FileDiff as FileDiffIcon } from "lucide-react";
import { shortPath } from "../lib/timeline";
import { useLive } from "../live/store";
import { Badge, Button, IconButton } from "../ui/controls";
import { Dialog, useToast } from "../ui/dialog";
import { WorkspaceMessage } from "../ui/workspace-page";
import { cx } from "../ui/presence";

const STATUS = {
  added: { words: "Added", tone: "success" as const },
  modified: { words: "Modified", tone: "info" as const },
  deleted: { words: "Deleted", tone: "danger" as const },
  unchanged: { words: "Back to the start", tone: "neutral" as const },
};

type Ask = { file: FileChange; hunk?: HunkView };

export function Changes({ sessionId, onEmpty }: { sessionId: string; onEmpty: React.ReactNode }) {
  const store = useLive();
  const toast = useToast();
  const timeline = store.timelines.get(sessionId);
  const running = store.isRunning(sessionId);
  const [files, setFiles] = useState<FileChange[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [ask, setAsk] = useState<Ask | undefined>(undefined);
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const fileSeq = timeline?.fileSeq ?? -1;

  const load = () => {
    setError(undefined);
    return store.changes(sessionId).then(
      (f) => {
        setFiles(f);
        setError(undefined);
      },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  useEffect(() => {
    void load();
    // Read again whenever a file change or a revert lands in the log.
  }, [sessionId, fileSeq]);

  if (error || !files) {
    return (
      <div className="p-3">
        {error
          ? <WorkspaceMessage retry={() => void load()}>Cairn couldn’t read the changes. {error}</WorkspaceMessage>
          : <WorkspaceMessage loading>Reading the changes…</WorkspaceMessage>}
      </div>
    );
  }
  if (files.length === 0) return <>{onEmpty}</>;

  const busy = running || timeline?.openTurn !== undefined;
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  const folders = timeline?.folders ?? [];

  const doRevert = async () => {
    const a = ask;
    setAsk(undefined);
    if (!a) return;
    try {
      await store.op({ op: "revert", sessionId, path: a.file.path, expectHash: a.file.currentHash, ...(a.hunk ? { hunk: a.hunk.index } : {}) });
      toast(a.hunk ? "That change was reverted." : `${shortPath(a.file.path, folders)} is back to how it was before this session.`, { tone: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    }
    void load();
  };

  return (
    <div className="flex flex-col gap-3 p-3" data-testid="changes">
      <div className="flex min-h-7 items-center gap-2 px-1">
        <p className="min-w-0 flex-1 text-[12px] text-muted-foreground">
          {files.length === 1 ? "1 file" : `${files.length} files`} changed by this session ·{" "}
          <span className="font-mono">
            <span className="text-success">+{added}</span> <span className="text-danger">−{removed}</span>
          </span>
        </p>
      </div>
      {(timeline?.pendingComments ?? 0) > 0 && (
        <div className="workspace-panel flex min-h-11 flex-wrap items-center gap-2 px-3 py-2 text-[12.5px]" data-testid="pending-comments">
          <MessageSquarePlus aria-hidden className="size-4 shrink-0 text-info" />
          <p className="min-w-0 flex-1">
            {timeline!.pendingComments === 1 ? "1 comment" : `${timeline!.pendingComments} comments`} for the model, read with your next message.
          </p>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void store.run({ action: "continue", sessionId }).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), { tone: "danger" }))} data-testid="send-comments">
            Send now
          </Button>
        </div>
      )}
      {files.map((f) => {
        const open = !closed.has(f.path);
        const s = STATUS[f.status];
        return (
          <section key={f.path} className="workspace-panel overflow-hidden" aria-label={`Changes to ${shortPath(f.path, folders)}`} data-testid="change-file" data-path={f.path} data-status={f.status}>
            <div className={cx("flex min-h-10 min-w-0 items-center gap-2 px-2", open && f.hunks.length > 0 && "border-b")}>
              <button
                type="button"
                aria-expanded={open}
                onClick={() =>
                  setClosed((c) => {
                    const next = new Set(c);
                    if (next.has(f.path)) next.delete(f.path);
                    else next.add(f.path);
                    return next;
                  })
                }
                className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left text-[12.5px] transition-colors hover:bg-muted/60"
              >
                <ChevronRight aria-hidden className={cx("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-90")} />
                <FileDiffIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <bdi className="min-w-0 flex-1 truncate font-mono text-[12px]" title={f.path}>
                  {shortPath(f.path, folders)}
                </bdi>
                <span className="shrink-0 font-mono text-[11.5px] tabular-nums">
                  <span className="text-success">+{f.added}</span> <span className="text-danger">−{f.removed}</span>
                </span>
              </button>
              <Badge tone={s.tone}>{s.words}</Badge>
              <IconButton size="sm" label={busy ? "Revert is possible when the session is not running" : `Revert ${shortPath(f.path, folders)} to how it was before this session`} disabled={busy || f.status === "unchanged"} onClick={() => setAsk({ file: f })} data-testid="revert-file">
                <Undo2 aria-hidden className="size-3.5" />
              </IconButton>
            </div>
            {f.note && <p className="px-3 py-2 text-[12px] text-muted-foreground">{f.note}</p>}
            {open && f.hunks.map((h) => <Hunk key={h.index} file={f} hunk={h} sessionId={sessionId} busy={busy} onRevert={() => setAsk({ file: f, hunk: h })} />)}
          </section>
        );
      })}
      <Dialog
        open={ask !== undefined}
        onClose={() => setAsk(undefined)}
        title={ask?.hunk ? "Revert this change?" : "Revert this file?"}
        description={
          ask?.hunk
            ? "These lines go back to exactly how they were before this session; the file's other changes stay. The current version is backed up, so you can rewind this."
            : ask?.file.status === "added"
              ? "This session created this file: reverting deletes it. The current version is backed up, so you can rewind this."
              : "The file goes back to exactly how it was before this session. The current version is backed up, so you can rewind this."
        }
        testId="revert-dialog"
        actions={
          <>
            <Button onClick={() => setAsk(undefined)}>Cancel</Button>
            <Button variant="primary" onClick={() => void doRevert()} data-testid="revert-confirm">
              Revert
            </Button>
          </>
        }
      >
        <p className="truncate font-mono text-[12px]" title={ask?.file.path}>
          {ask ? shortPath(ask.file.path, folders) : ""}
          {ask?.hunk ? ` · ${ask.hunk.header}` : ""}
        </p>
      </Dialog>
    </div>
  );
}

/** One hunk: its header with a revert button, and its lines; a line number opens a comment on that line. */
function Hunk({ file, hunk, sessionId, busy, onRevert }: { file: FileChange; hunk: HunkView; sessionId: string; busy: boolean; onRevert: () => void }) {
  const store = useLive();
  const toast = useToast();
  const [commenting, setCommenting] = useState<{ line: number; side: "new" | "old" } | undefined>(undefined);
  const [text, setText] = useState("");
  const submit = async () => {
    if (!commenting || text.trim() === "") return;
    try {
      await store.op({ op: "comment", sessionId, path: file.path, line: commenting.line, side: commenting.side, text: text.trim() });
      setCommenting(undefined);
      setText("");
      toast("Comment saved. The model reads it, with the file and line, in its next request.", { tone: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), { tone: "danger" });
    }
  };
  return (
    <div className="border-b last:border-b-0" data-testid="hunk" data-hunk={hunk.index}>
      <div className="flex h-8 min-w-0 items-center gap-2 bg-info-soft/60 pr-1.5 pl-3">
        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-info">{hunk.header}</span>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onRevert} data-testid="revert-hunk" className="h-6 px-2 text-[12px]">
          <Undo2 aria-hidden className="size-3" />
          Revert change
        </Button>
      </div>
      <table className="w-full table-fixed border-collapse font-mono text-[12px] leading-[1.6]" dir="ltr">
        <colgroup>
          <col className="w-11" />
          <col className="w-5" />
          <col />
        </colgroup>
        <tbody>
          {hunk.lines.map((l, i) => {
            const line = l.kind === "-" ? l.oldLine : l.newLine;
            const side: "new" | "old" = l.kind === "-" ? "old" : "new";
            const isOpen = commenting !== undefined && commenting.line === line && commenting.side === side;
            return [
              <tr key={i} className={cx("group", l.kind === "+" ? "bg-diff-add" : l.kind === "-" ? "bg-diff-del" : undefined)}>
                <td className="p-0 align-top">
                  <button
                    type="button"
                    className="flex h-[1.6em] w-full items-center justify-end gap-0.5 pr-1.5 text-right text-muted-foreground tabular-nums hover:text-info focus-visible:text-info"
                    aria-label={`Comment on line ${line ?? ""}${side === "old" ? " as it was" : ""}`}
                    title="Comment on this line"
                    onClick={() => line && setCommenting({ line, side })}
                    data-testid="line-comment"
                    data-line={line}
                    data-side={side}
                  >
                    <MessageSquarePlus aria-hidden className="size-3 opacity-0 transition-opacity group-hover:opacity-100" />
                    {line ?? ""}
                  </button>
                </td>
                <td className={cx("text-center align-top select-none", l.kind === "+" && "bg-diff-add-strong text-diff-add-fg", l.kind === "-" && "bg-diff-del-strong text-diff-del-fg")}>
                  <span aria-hidden>{l.kind === "+" ? "+" : l.kind === "-" ? "−" : ""}</span>
                  <span className="visually-hidden">{l.kind === "+" ? "added" : l.kind === "-" ? "removed" : ""}</span>
                </td>
                <td className="pr-3 pl-2 align-top break-all whitespace-pre-wrap text-foreground">{l.text || " "}</td>
              </tr>,
              isOpen ? (
                <tr key={`c${i}`}>
                  <td colSpan={3} className="bg-card px-3 py-2 font-sans">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void submit();
                      }}
                      className="flex flex-col gap-1.5"
                    >
                      <label className="text-[12px] text-muted-foreground" htmlFor={`comment-${hunk.index}-${i}`}>
                        Comment on line {line}
                      </label>
                      <textarea
                        id={`comment-${hunk.index}-${i}`}
                        autoFocus
                        rows={2}
                        dir="auto"
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") setCommenting(undefined);
                          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
                        }}
                        placeholder="What should change here?"
                        data-testid="comment-text"
                        className="w-full resize-none rounded-lg border border-input bg-background px-2.5 py-1.5 text-[13px] outline-none placeholder:text-subtle-foreground focus:border-ring focus:ring-4 focus:ring-ring/15"
                      />
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="ghost" onClick={() => setCommenting(undefined)}>
                          Cancel
                        </Button>
                        <Button size="sm" variant="primary" type="submit" disabled={text.trim() === ""} data-testid="comment-save">
                          Comment
                        </Button>
                      </div>
                    </form>
                  </td>
                </tr>
              ) : null,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}
