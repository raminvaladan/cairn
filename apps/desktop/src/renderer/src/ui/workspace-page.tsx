import type { ReactNode } from "react";
import { CircleAlert, LoaderCircle } from "lucide-react";
import { Button } from "./controls";
import { cx } from "./presence";
import "../styles/workspace-page.css";

export function WorkspacePage({ children, testId, className }: { children: ReactNode; testId: string; className?: string }) {
  return (
    <div className="workspace-page @container h-full overflow-y-auto" data-testid={testId}>
      <div className={cx("workspace-page-content", className)}>{children}</div>
    </div>
  );
}

export function WorkspaceHeader({ title, icon, children, actions }: { title: ReactNode; icon: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="workspace-page-header">
      <span className="workspace-page-icon" aria-hidden>{icon}</span>
      <div className="workspace-page-heading">
        <h2>{title}</h2>
        {children && <p>{children}</p>}
      </div>
      {actions && <div className="workspace-page-actions">{actions}</div>}
    </header>
  );
}

export function WorkspaceMessage({ children, loading = false, retry, testId }: { children: ReactNode; loading?: boolean; retry?: () => void; testId?: string }) {
  return (
    <div className="workspace-message" data-tone={retry ? "danger" : undefined} data-testid={testId}>
      {loading && <LoaderCircle aria-hidden className="size-4 shrink-0 animate-spin motion-reduce:animate-none" />}
      {retry && <CircleAlert aria-hidden className="size-4 shrink-0" />}
      <p role={retry ? "alert" : "status"}>{children}</p>
      {retry && <Button size="sm" onClick={retry}>Retry</Button>}
    </div>
  );
}
