import { ChevronRight, FileCode2 } from "lucide-react";
import { useId, useState } from "react";
import { cx } from "./presence";

export interface DiffLine {
  kind: "context" | "add" | "del" | "hunk";
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** Parses a unified diff's hunks (from the first `@@`) into numbered lines. Headers above the first hunk are skipped. */
export function parseUnifiedDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of diff.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      lines.push({ kind: "hunk", text: raw });
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    if (raw.startsWith("+")) lines.push({ kind: "add", text: raw.slice(1), newNo: newNo++ });
    else if (raw.startsWith("-")) lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++ });
    else lines.push({ kind: "context", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
  }
  return lines;
}

/**
 * One file's change: a header (file, counts, a button that folds it) and its lines with both line numbers and a
 * sign column. Additions and deletions are told apart by the sign (+ / −) and by words for assistive technology, not
 * by colour alone (brief §6.7). Always left-to-right; long lines scroll inside the block, never the window.
 */
export function DiffBlock({ path, diff, defaultOpen = true }: { path: string; diff: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const lines = parseUnifiedDiff(diff);
  const added = lines.filter((l) => l.kind === "add").length;
  const removed = lines.filter((l) => l.kind === "del").length;
  const bodyId = useId();
  return (
    <section dir="ltr" aria-label={`Changes to ${path}`} className="overflow-hidden rounded-xl border bg-card">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((o) => !o)}
        className={cx("flex h-9 w-full min-w-0 items-center gap-2 px-3 text-left text-[12.5px] transition-colors hover:bg-muted/60", open && "border-b")}
      >
        <ChevronRight aria-hidden className={cx("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-90")} />
        <FileCode2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{path}</span>
        <span className="shrink-0 font-mono text-[11.5px] text-diff-add-fg">
          <span className="visually-hidden">{added} lines added, </span>
          <span aria-hidden>+{added}</span>
        </span>
        <span className="shrink-0 font-mono text-[11.5px] text-diff-del-fg">
          <span className="visually-hidden">{removed} lines removed</span>
          <span aria-hidden>−{removed}</span>
        </span>
      </button>
      <div id={bodyId} data-open={open || undefined} className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-200 ease-out data-open:grid-rows-[1fr]">
        <div className="min-h-0 overflow-hidden" inert={!open || undefined}>
          <div className="overflow-x-auto" tabIndex={open ? 0 : -1} role="region" aria-label={`${path} diff lines`}>
            <table className="w-full border-collapse font-mono text-[12px] leading-[1.6]">
              <tbody>
                {lines.map((line, i) =>
                  line.kind === "hunk" ? (
                    <tr key={i} className="bg-info-soft">
                      <td colSpan={4} className="px-3 py-0.5 text-[11.5px] whitespace-pre text-info">
                        {line.text}
                      </td>
                    </tr>
                  ) : (
                    <tr key={i} className={line.kind === "add" ? "bg-diff-add" : line.kind === "del" ? "bg-diff-del" : undefined}>
                      <td className="w-10 px-2 text-right text-muted-foreground tabular-nums select-none">{line.oldNo ?? ""}</td>
                      <td className="w-10 px-2 text-right text-muted-foreground tabular-nums select-none">{line.newNo ?? ""}</td>
                      <td
                        className={cx(
                          "w-5 text-center select-none",
                          line.kind === "add" && "bg-diff-add-strong text-diff-add-fg",
                          line.kind === "del" && "bg-diff-del-strong text-diff-del-fg",
                        )}
                      >
                        <span aria-hidden>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
                        <span className="visually-hidden">{line.kind === "add" ? "added" : line.kind === "del" ? "removed" : ""}</span>
                      </td>
                      <td className="pr-4 pl-2 whitespace-pre text-foreground">{line.text || " "}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
