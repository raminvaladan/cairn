import { FolderOpen, KeyRound } from "lucide-react";
import { useState } from "react";
import type { KnowledgeView } from "@cairn/protocol";
import { useLive } from "../live/store";
import { Button } from "../ui/controls";
import { Dialog } from "../ui/dialog";
import "../styles/workspace-page.css";
import { SharingQuestion, UpForkSignIn } from "./Mcp";
import { AddKeyForm } from "./Settings";

export function FirstRun({ onPickFolder, onNewProject, onNetwork, onSkip }: {
  onPickFolder: () => void;
  onNewProject: () => void;
  onNetwork: () => void;
  onSkip: () => void;
}) {
  const store = useLive();
  const [adding, setAdding] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [knowledge, setKnowledge] = useState<KnowledgeView>();
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState("");
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const account = store.accounts.find((a) => a.hasKey);

  const diagnose = async () => {
    if (!account) return;
    setError("");
    setStatus("");
    setChecking(true);
    try {
      const reply = await window.cairn.providers.test(account.id);
      if (!reply.ok) throw new Error(reply.error);
      if (!reply.report.ok) throw new Error(reply.report.summary);
      setStatus(reply.report.summary);
    } catch (e) {
      fail(e);
    } finally {
      setChecking(false);
    }
  };

  return (
    <section aria-labelledby="first-run-title" data-testid="first-run" className="first-run-workspace @container min-h-0 flex-1 overflow-y-auto">
      <div className="workspace-page-content first-run-content">
        <header className="workspace-page-header">
          <div className="workspace-page-heading">
            <h2 id="first-run-title">Welcome to Cairn Code</h2>
          </div>
        </header>
        <div className="workspace-panel p-4">
          <div className="flex items-center gap-2.5">
            <span className="workspace-page-icon"><KeyRound aria-hidden /></span>
            <h3 className="text-sm font-semibold">Connect a model</h3>
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">Add a provider key to run a task. Sign in to UpFork if you want its knowledge and account features.</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {!signedIn && <UpForkSignIn label="Sign in to UpFork" onDone={() => {
              setSignedIn(true);
              void store.op({ op: "upfork.account" }).then((r) => setKnowledge(r.knowledge), fail);
            }} />}
            {signedIn && <span className="text-[13px] font-medium text-success" role="status">Signed in to UpFork</span>}
            {!adding && <Button size="sm" onClick={() => { setError(""); setAdding(true); }} data-testid="first-run-add-key">Add a key</Button>}
            <Button size="sm" variant="ghost" onClick={onNetwork}>Connection settings</Button>
            {account && <Button size="sm" variant="ghost" disabled={checking} onClick={() => void diagnose()}>{checking ? "Testing…" : "Test connection"}</Button>}
          </div>
          {adding && <AddKeyForm onDone={() => { setAdding(false); setError(""); }} fail={fail} />}
          {error && <p className="mt-2 text-[13px] text-danger" role="alert">{error}</p>}
          {status && <p className="mt-2 text-[13px]" role="status">{status}</p>}
        </div>
        <div className="workspace-panel p-4">
          <div className="flex items-center gap-2.5">
            <span className="workspace-page-icon"><FolderOpen aria-hidden /></span>
            <h3 className="text-sm font-semibold">Choose where to work</h3>
          </div>
          <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">Open a folder, then describe your first task in the composer.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={onPickFolder} data-testid="empty-action">Open a folder…</Button>
            <Button size="sm" onClick={onNewProject}>New project…</Button>
            <Button size="sm" variant="ghost" onClick={onSkip}>Skip setup</Button>
          </div>
        </div>
      </div>
      <SharingQuestion open={signedIn && knowledge !== undefined && !knowledge.sharingAsked} onKnowledge={setKnowledge} />
    </section>
  );
}

export function ProjectLessons({ folder, parentInGit, busy, error, onClose, onChoose }: {
  folder: string;
  parentInGit?: boolean | undefined;
  busy: boolean;
  error: string;
  onClose: () => void;
  onChoose: (enabled: boolean) => void;
}) {
  return (
    <Dialog open onClose={onClose} title="Keep lessons from this project?" testId="project-lessons"
      description="When you fix an error that had no known answer, Cairn can write down what went wrong and what solved it. Next time the same problem shows up, here or in another project, Cairn already knows the fix and you don't lose the time again."
      note="You can change this later in Settings."
      actions={<>
        <Button disabled={busy} onClick={() => onChoose(false)}>No, this project is private</Button>
        <Button disabled={busy} variant="primary" data-primary onClick={() => onChoose(true)}>Yes, keep lessons</Button>
      </>}
    >
      <p>Nothing is sent anywhere without your click. Each lesson is shown to you first, with paths, names and secrets removed.</p>
      <p className="mt-2 break-all text-muted-foreground">{folder}</p>
      {parentInGit && <p className="mt-2 text-warning">The parent folder is inside a Git repository. Keep private files in a separate folder outside Git.</p>}
      {error && <p className="mt-2 text-danger" role="alert">{error}</p>}
    </Dialog>
  );
}
