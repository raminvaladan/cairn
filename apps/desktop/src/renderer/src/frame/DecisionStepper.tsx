import { Button } from "../ui/controls";

/** Controlled navigation for a single question in a multi-question decision. */
export function DecisionStepper({
  current,
  total,
  canGoBack,
  canAdvance,
  canSkip,
  busy = false,
  submitLabel = "Submit",
  onBack,
  onNext,
  onSkip,
  onSubmit,
}: {
  current: number;
  total: number;
  canGoBack: boolean;
  canAdvance: boolean;
  canSkip: boolean;
  busy?: boolean;
  submitLabel?: string;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
  onSubmit: () => void;
}) {
  const valid = Number.isInteger(current) && Number.isInteger(total) && total > 0 && current >= 0 && current < total;
  if (!valid) return null;
  const last = current === total - 1;

  return (
    <nav aria-label="Question navigation" data-testid="decision-stepper" className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex gap-1.5">
          <Button size="sm" variant="ghost" disabled={!canGoBack || busy} onClick={onBack}>Back</Button>
          {!last && <Button size="sm" disabled={!canAdvance || busy} onClick={onNext}>Next</Button>}
          {canSkip && <Button size="sm" variant="ghost" disabled={busy} onClick={onSkip}>Skip</Button>}
        </div>
        {last && <Button size="sm" variant="primary" disabled={!canAdvance || busy} onClick={onSubmit}>{submitLabel}</Button>}
    </nav>
  );
}
