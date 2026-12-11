import { useEffect, useRef } from "react";
import { dismissFloatingLayers } from "../lib/layers";
import { Menu, type MenuItem } from "../ui/menu";
import { bridge } from "../ui/presence";
import type { Command } from "./Palette";

const LABELS = ["File", "Edit", "View", "Help"] as const;
const EDIT_ACTIONS = [
  ["undo", "Undo", "Ctrl+Z"],
  ["redo", "Redo", "Ctrl+Y"],
  ["cut", "Cut", "Ctrl+X"],
  ["copy", "Copy", "Ctrl+C"],
  ["paste", "Paste", "Ctrl+V"],
  ["selectAll", "Select all", "Ctrl+A"],
] as const;

type EditAction = (typeof EDIT_ACTIONS)[number][0];

const EDITOR = "textarea, input:not([type]), input[type=text], input[type=search], [contenteditable=true]";

export function DesktopMenus({ commands, detailsOpen, sidebarOpen, onPalette }: { commands: Command[]; detailsOpen: boolean; sidebarOpen: boolean; onPalette: () => void }) {
  const bar = useRef<HTMLDivElement>(null);
  const file = useRef<(() => void) | null>(null);
  const edit = useRef<(() => void) | null>(null);
  const view = useRef<(() => void) | null>(null);
  const help = useRef<(() => void) | null>(null);
  const editor = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const remember = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      if (bar.current?.contains(event.target) || event.target.closest("[role=menu]")) return;
      editor.current = event.target.closest<HTMLElement>(EDITOR);
    };
    document.addEventListener("focusin", remember);
    return () => document.removeEventListener("focusin", remember);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "F10" && !event.altKey) {
        event.preventDefault();
        bar.current?.querySelector("button")?.focus();
        return;
      }
      if (!event.altKey) return;
      const menu = { f: file, e: edit, v: view, h: help }[event.key.toLowerCase()];
      if (!menu?.current || bar.current?.closest("[inert]")) return;
      event.preventDefault();
      dismissFloatingLayers();
      menu.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const runEdit = (action: EditAction) => {
    const current = editor.current;
    const selection = document.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
    if (current?.isConnected && !current.closest("[inert]")) current.focus({ preventScroll: true });
    else if (action === "copy" && range && !range.collapsed) {
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    // Chromium's editing commands retain undo history and emit the input events React uses.
    if (action === "paste") {
      if (document.activeElement === current) void bridge()?.pasteClipboard().catch(() => undefined);
    } else document.execCommand(action);
  };

  const action = (id: string, label: string, hint?: string): MenuItem => {
    const command = commands.find((entry) => entry.id === id);
    return { id, label, ...(hint ? { hint } : {}), disabled: !command, onSelect: () => command?.run() };
  };

  const menus = [
    { ref: file, items: [action("new", "New session", "Ctrl+N"), action("open", "Open folder…"), action("project-new", "New project…"), "separator", action("settings", "Settings", "Ctrl+,")] },
    { ref: edit, items: EDIT_ACTIONS.map(([id, label, hint]) => ({ id, label, hint, onSelect: () => runEdit(id) })) },
    { ref: view, items: [action("sidebar", sidebarOpen ? "Collapse sidebar" : "Expand sidebar", "Ctrl+B"), action("panel", detailsOpen ? "Close Session details" : "Session details", "Ctrl+J"), { id: "palette", label: "Command palette", hint: "Ctrl+K", onSelect: onPalette }, "separator", action("environments", "Environments"), action("board", "Overnight board")] },
    { ref: help, items: [action("help", "Cairn help"), action("ping", "Ping the core"), "separator", action("updates", "Check for updates…"), action("about", "About Cairn Code")] },
  ] satisfies { ref: typeof file; items: (MenuItem | "separator")[] }[];

  return (
    <div ref={bar} className="app-no-drag flex shrink-0 items-center gap-0.5" role="group" aria-label="App menus">
      {menus.map(({ ref, items }, index) => {
        const label = LABELS[index]!;
        return (
          <div
            key={label}
            onKeyDown={(event) => {
              if (event.defaultPrevented || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
              event.preventDefault();
              const next = (index + (event.key === "ArrowRight" ? 1 : -1) + LABELS.length) % LABELS.length;
              if (event.target instanceof Element && event.target.closest("[role=menu]")) {
                dismissFloatingLayers();
                menus[next]?.ref.current?.();
              } else bar.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
            }}
          >
            <Menu label={label} trigger={label} items={items} openRef={ref} triggerClassName="desktop-menu-trigger" />
          </div>
        );
      })}
    </div>
  );
}
