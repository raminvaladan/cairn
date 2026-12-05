import { Button } from "../ui/controls";

/** Review-only surface. The owner keeps the original draft and attachments and decides what to send. */
export function PromptProposal({
  proposal,
  notes = "",
  onNotesChange,
  onUseRefined,
  onSendOriginal,
  onBack,
  pending = false,
  error,
}: {
  proposal: string;
  notes?: string;
  onNotesChange?: (notes: string) => void;
  onUseRefined: (proposal: string, notes: string) => void;
  onSendOriginal: () => void;
  onBack: () => void;
  pending?: boolean;
  error?: string;
}) {
  return (
    <section aria-label="Review refined prompt" data-testid="prompt-proposal" className="rounded-xl border bg-card p-3.5 shadow-xs">
      <h2 className="text-sm font-semibold">Review refined prompt</h2>
      {proposal ? <p dir="auto" className="mt-1 whitespace-pre-wrap text-start text-sm">{proposal}</p> : <p className="mt-1 text-sm text-muted-foreground">A refined prompt is unavailable. You can send your original prompt or go back to edit.</p>}
      {onNotesChange && <label className="mt-3 block text-xs text-muted-foreground">Optional notes<textarea dir="auto" value={notes} onChange={(event) => onNotesChange(event.currentTarget.value)} className="mt-1 min-h-16 w-full rounded-md border bg-background p-2 text-start text-sm text-foreground" /></label>}
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      {pending && <p role="status" className="mt-2 text-xs text-muted-foreground">Preparing your choice…</p>}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>Back to edit</Button>
        <Button size="sm" variant="ghost" onClick={onSendOriginal} disabled={pending}>Send original</Button>
        <Button size="sm" variant="primary" onClick={() => onUseRefined(proposal, notes)} disabled={pending || !proposal.trim()}>Use refined prompt</Button>
      </div>
    </section>
  );
}
