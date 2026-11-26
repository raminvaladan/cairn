import type { Notice } from "@cairn/protocol";
import { Button } from "./controls";
import { cx } from "./presence";

export function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2">
      <p role="alert" className="min-w-0 flex-1 text-[12.5px] text-danger">{message}</p>
      <Button size="sm" onClick={retry}>Retry</Button>
    </div>
  );
}

/**
 * The warning rule (P14b; Ramin, 2026-11-13): a warning says what happened (the caller shows it as the title), why
 * (only when Cairn knows; a guess is marked "a guess"), what Cairn is doing about it now, and what you can do.
 */
export function NoticeParts({ notice, className }: { notice: Notice; className?: string }) {
  return (
    <dl className={cx("mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-0.5 text-[12.5px]", className)} data-testid="notice-parts">
      {notice.why && (
        <>
          <dt className="text-subtle-foreground">Why</dt>
          <dd className="min-w-0 break-words text-muted-foreground" data-part="why" data-guess={notice.guess ? "true" : "false"}>
            {notice.guess && <span className="mr-1.5 rounded-full border px-1.5 py-px text-[11px] text-muted-foreground">a guess</span>}
            {notice.why}
          </dd>
        </>
      )}
      <dt className="text-subtle-foreground">Cairn</dt>
      <dd className="min-w-0 break-words text-muted-foreground" data-part="doing">
        {notice.doing}
      </dd>
      <dt className="text-subtle-foreground">You</dt>
      <dd className="min-w-0 break-words text-foreground/85" data-part="can">
        {notice.can}
      </dd>
    </dl>
  );
}
