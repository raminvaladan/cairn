import { Button } from "../ui/controls";
import { Dialog } from "../ui/dialog";

const SHORTCUTS = [
  ["Ctrl+N", "New session"],
  ["Ctrl+K", "Command palette"],
  ["Ctrl+,", "Settings"],
  ["Ctrl+B", "Toggle sidebar"],
  ["Ctrl+J", "Toggle Session details"],
  ["F10", "Focus the app menus"],
  ["Alt+F/E/V/H", "Open File, Edit, View or Help"],
  ["F6 / Shift+F6", "Move between workspace regions"],
  ["Esc", "Close a dialog, menu or Session details"],
] as const;

export function Help({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Cairn help" description="Your first task, its proof, and the shortcuts to get there."
      width="lg" testId="help-dialog" actions={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <div className="grid gap-5 border-t pt-4 sm:grid-cols-2">
        <section className="min-w-0" aria-labelledby="help-first-task">
          <h3 id="help-first-task" className="font-medium text-foreground">Run a first task</h3>
          <ol className="mt-2 list-decimal space-y-2 ps-5 text-muted-foreground">
            <li>Add a provider key in <strong>Settings → Models and keys</strong>.</li>
            <li>Choose a folder and model. Use <strong>Manual</strong> mode to review permission requests.</li>
            <li>Describe a small change and how to check it. Review any criteria or questions Cairn shows before or during work.</li>
            <li>Open <strong>Changes</strong> for the diff and <strong>Proof</strong> for the checks that actually ran.</li>
          </ol>
        </section>
        <section className="min-w-0" aria-labelledby="help-shortcuts">
          <h3 id="help-shortcuts" className="font-medium text-foreground">Keyboard shortcuts</h3>
          <dl className="mt-2 divide-y">
            {SHORTCUTS.map(([keys, action]) => (
              <div key={keys} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 py-1.5 first:pt-0">
                <dt className="text-muted-foreground">{action}</dt>
                <dd><kbd className="whitespace-nowrap rounded border bg-background px-1.5 py-0.5 font-mono text-[11px]">{keys}</kbd></dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      <section className="mt-4 rounded-xl border bg-background px-3.5 py-3" aria-labelledby="help-connection">
        <h3 id="help-connection" className="font-medium">If the model can’t connect</h3>
        <p className="mt-1 text-muted-foreground">Test your provider key in Models and keys. If the connection still fails, check the proxy in Network. For a session waiting on you, open Waiting for you in the sidebar.</p>
      </section>
    </Dialog>
  );
}
