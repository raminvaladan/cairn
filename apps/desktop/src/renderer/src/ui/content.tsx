import { Check, Copy } from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { rehypeBidi } from "../lib/rehype-bidi";
import { useToast } from "./dialog";
import { Button } from "./controls";

/** Copies text, or says plainly that it could not. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.cairn) return (await window.cairn.writeClipboardText(text)).ok;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyAction({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <Button size="sm" variant="ghost" aria-label={label} className="text-muted-foreground" onClick={async () => {
      if (await copyText(text)) setCopied(true);
      else toast("Could not copy. Select the text and press Ctrl+C.", { tone: "danger" });
    }}>
      {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
      <span aria-hidden>{copied ? "Copied" : "Copy"}</span>
      <span role="status" className="sr-only">{copied ? "Copied to clipboard" : ""}</span>
    </Button>
  );
}

function CodeBlock({ language, code, copyReady }: { language?: string | undefined; code: string; copyReady: boolean }) {
  return (
    <div className={copyReady ? "content-code content-copy-ready" : "content-code"} dir="ltr">
      <div className="flex h-8 items-center justify-between border-b pr-1 pl-3 text-[11.5px] text-muted-foreground">
        <span className={copyReady ? undefined : "font-mono"}>{copyReady ? "Plain text" : language ?? "text"}</span>
        <CopyAction label={copyReady ? "Copy plain text" : "Copy code"} text={code} />
      </div>
      <pre dir={copyReady ? "auto" : undefined} tabIndex={0} aria-label={copyReady ? "Plain text" : `${language ?? "text"} code`}>
        {copyReady ? code : <code>{code}</code>}
      </pre>
    </div>
  );
}

function plainText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(plainText).join("");
  return "";
}

const components: Components = {
  pre: ({ children }) => {
    // react-markdown gives <pre><code className="language-x">…</code></pre>; render our own block from it.
    const code = Array.isArray(children) ? children[0] : children;
    const props = (code as { props?: { className?: string; children?: ReactNode } } | undefined)?.props;
    const className = props?.className ?? "";
    const language = /language-([\w+#-]+)/.exec(className)?.[1];
    return <CodeBlock language={language} copyReady={className === "language-cairn-copy"} code={plainText(props?.children).replace(/\n$/, "")} />;
  },
  // Links are shown, not followed: opening a browser is a later feature that goes through main (P10).
  a: ({ children, href }) => (
    <span className="content-link" title={href}>
      {children}
    </span>
  ),
  table: ({ children, dir }) => (
    <div className="content-table" dir={dir}>
      <table dir={dir}>{children}</table>
    </div>
  ),
  img: ({ alt }) => <span className="text-muted-foreground">[{alt || "image"}]</span>,
};

/**
 * Text the user or a model wrote, as markdown, made to read right in Persian and English (brief §6.6). Direction is
 * set per block by lib/rehype-bidi.ts; this component adds the code blocks with a copy button and the styles of
 * styles/content.css. No raw HTML is rendered (react-markdown's default), so content can never inject markup.
 */
export const Content = memo(function Content({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`content ${className ?? ""}`} data-selectable>
      {rendered(text)}
    </div>
  );
});

/**
 * Parsed content, kept per text. A virtualised transcript unmounts rows that scroll away and mounts them again when
 * they come back; parsing the markdown again each time is the costliest work in a fast scroll. React elements are
 * immutable, so one element can be mounted any number of times. The least recently used entries go past 400.
 */
const cache = new Map<string, ReactNode>();
function rendered(text: string): ReactNode {
  const hit = cache.get(text);
  if (hit !== undefined) {
    cache.delete(text);
    cache.set(text, hit);
    return hit;
  }
  const node = (
    <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeBidi]} components={components}>
      {text}
    </Markdown>
  );
  cache.set(text, node);
  if (cache.size > 400) cache.delete(cache.keys().next().value!);
  return node;
}
