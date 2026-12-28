import { useEffect, useRef, useState } from "react";
import { Mic, Square, Volume2, X } from "lucide-react";
import type { LiveStore } from "../live/store";
import { Button, IconButton } from "../ui/controls";

type Quote = Awaited<ReturnType<typeof options>>[number];
type Props = {
  op: LiveStore["op"];
  disabled: boolean;
  reply: string | undefined;
  insert: (value: string) => void;
};

async function options(op: Props["op"]) {
  return (await op({ op: "upfork.voice.options" })).quotes;
}

const rate = 16000;
const limit = rate * 15;

export function wav(samples: Int16Array): string {
  const bytes = new Uint8Array(44 + samples.byteLength);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("RIFF"));
  bytes.set(new TextEncoder().encode("WAVEfmt "), 8);
  bytes.set(new TextEncoder().encode("data"), 36);
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, samples.byteLength, true);
  bytes.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), 44);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function release(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

export function Voice({ op, disabled, reply, insert }: Props) {
  const [open, setOpen] = useState(false);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const generation = useRef(0);
  const cleanup = useRef<() => void>(() => {});
  const finish = useRef<(() => void) | undefined>(undefined);


  function stop() {
    generation.current++;
    cleanup.current();
    cleanup.current = () => {};
    finish.current = undefined;
    setBusy(false);
    setSeconds(0);
    setStatus("");
  }

  function close() {
    stop();
    setOpen(false);
    setPreview(undefined);
    setQuotes([]);
  }

  useEffect(() => {
    const interrupt = () => stop();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close();
      }
    };
    if (!open) return;
    window.addEventListener("blur", interrupt);
    window.addEventListener("keydown", escape, true);
    document.addEventListener("visibilitychange", interrupt);
    return () => {
      window.removeEventListener("blur", interrupt);
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("visibilitychange", interrupt);
      generation.current++;
      cleanup.current();
    };
  }, [open]);

  useEffect(() => {
    if (disabled) close();
  }, [disabled]);

  async function show() {
    if (open) return close();
    setOpen(true);
    setStatus("Checking voice access…");
    const id = ++generation.current;
    try {
      const current = await options(op);
      if (generation.current !== id) return;
      setQuotes(current);
      if (current.some(q => q.feature === "hear")) setStatus("Hold to dictate · Release to transcribe");
      else if (current.length) setStatus("Reading aloud available for the latest reply.");
      else setStatus("Voice unavailable on this plan. You can type below.");
    } catch {
      if (generation.current === id) setStatus("Sign in or check your connection. You can type below.");
    }
  }

  function refresh() {
    const id = generation.current;
    void options(op).then(current => {
      if (id === generation.current) setQuotes(current);
    }).catch(() => {
      if (id === generation.current) setQuotes([]);
    });
  }

  function failed(id: number, error: unknown) {
    if (id !== generation.current) return;
    stop();
    refresh();
    const name = error instanceof Error ? error.name : "";
    setStatus(name === "NotAllowedError" ? "Microphone blocked. Check system permissions or type below."
      : name === "NotFoundError" || name === "NotReadableError" ? "Microphone unavailable. You can type below."
      : "Voice unavailable. Check your plan, budget or connection, or type below.");
  }

  async function record(quote: Quote) {
    stop();
    const id = generation.current;
    setBusy(true);
    setStatus("Waiting for microphone…");
    finish.current = stop;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new DOMException("", "NotFoundError");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (id !== generation.current) return release(stream);
      cleanup.current = () => release(stream);
      const context = new AudioContext({ sampleRate: rate });
      cleanup.current = () => { release(stream); void context.close(); };
      const source = context.createMediaStreamSource(stream);
      const node = context.createScriptProcessor(1024, 1, 1);
      const samples = new Int16Array(limit);
      let count = 0;
      cleanup.current = () => {
        node.onaudioprocess = null;
        source.disconnect();
        node.disconnect();
        release(stream);
        void context.close();
      };
      for (const track of stream.getTracks()) track.onended = () => failed(id, new DOMException("", "NotReadableError"));
      finish.current = () => {
        if (generation.current !== id) return;
        stop();
        if (!count) {
          setStatus("No audio captured. Hold the button while speaking.");
          return;
        }
        const request = generation.current;
        setBusy(true);
        setStatus(`Transcribing ${(count / rate).toFixed(1)} s…`);
        void op({ op: "upfork.voice", quote, wav: wav(samples.subarray(0, count)) }).then(({ output }) => {
          if (request !== generation.current) return;
          stop();
          refresh();
          if ("text" in output && output.text.trim()) {
            setPreview(output.text);
            setStatus(`Review transcript · ${(count / rate).toFixed(1)} s recorded`);
          } else setStatus("No speech detected. You can type below.");
        }).catch(error => failed(request, error));
      };
      node.onaudioprocess = event => {
        if (generation.current !== id) return;
        // The output stays silent. Only the input is copied, never routed to speakers.
        event.outputBuffer.getChannelData(0).fill(0);
        const input = event.inputBuffer.getChannelData(0);
        for (const value of input) {
          if (count === limit) break;
          samples[count++] = Math.round(Math.max(-1, Math.min(1, value)) * 32767);
        }
        setSeconds(Math.floor(count / rate));
        if (count === limit) finish.current?.();
      };
      source.connect(node);
      node.connect(context.destination);
      setStatus("Listening · Release to transcribe");
      await context.resume();
    } catch (error) {
      failed(id, error);
    }
  }

  async function speak(quote: Quote) {
    if (!reply) return;
    stop();
    const id = generation.current;
    setBusy(true);
    setStatus("Preparing audio…");
    try {
      const { output } = await op({ op: "upfork.voice", quote, text: reply.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "") });
      if (id !== generation.current) return;
      if (!("wav" in output)) throw new Error();
      const bytes = Uint8Array.from(atob(output.wav), char => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      const audio = new Audio(url);
      cleanup.current = () => {
        audio.pause();
        audio.removeAttribute("src");
        audio.load();
        URL.revokeObjectURL(url);
      };
      audio.onended = () => { if (id === generation.current) { stop(); refresh(); } };
      audio.onerror = () => failed(id, new Error());
      setStatus("Reading aloud");
      await audio.play();
    } catch (error) {
      failed(id, error);
    }
  }

  const hear = quotes.find(q => q.feature === "hear");
  const read = quotes.find(q => q.feature === "speak");
  const cost = (quote: Quote) => `≤ ${quote.maximum} ${quote.currency}`;
  return <div className="relative">
    <IconButton size="sm" label="Voice" aria-expanded={open} disabled={disabled} onClick={() => void show()}>
      <Mic className="size-4" aria-hidden />
    </IconButton>
    {open && <div role="group" aria-label="Voice" className="absolute bottom-full -left-9 z-30 mb-2 w-[min(360px,75vw)] rounded-xl border bg-card p-3 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Voice · UpFork sandbox</span>
        <IconButton size="sm" label="Close voice" onClick={close}><X className="size-4" /></IconButton>
      </div>
      <p className="mb-2 text-xs text-muted-foreground">Audio or reply text goes to UpFork. Stopping after release may still use budget.</p>
      {quotes.map(q => <p key={q.feature} className="mb-1 text-xs text-muted-foreground">
        {q.feature === "hear" ? "Dictation" : "Read aloud"} · {q.remaining} s left under account limits
        {!q.available && " · Budget exhausted"}
      </p>)}
      <div className="flex flex-wrap gap-2">
        {hear && preview === undefined && <button type="button" className="flex touch-none select-none items-center gap-1 rounded-lg border px-2 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
          disabled={!hear.available}
          onPointerDown={event => {
            if (event.button !== 0 || busy) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            void record(hear);
          }}
          onBlur={() => { if (finish.current) stop(); }}
          onPointerUp={() => finish.current?.()} onPointerCancel={stop}
          onLostPointerCapture={() => { if (finish.current) stop(); }}
          onKeyDown={event => {
            if (event.key !== " " && event.key !== "Enter") return;
            event.preventDefault();
            if (!event.repeat && !busy) void record(hear);
          }}
          onKeyUp={event => {
            if (event.key === " " || event.key === "Enter") {
              event.preventDefault();
              finish.current?.();
            }
          }}>
          <Mic className="size-4" /> Hold · 15 s · {cost(hear)}
        </button>}
        {read && reply?.trim() && <Button size="sm" disabled={busy || !read.available} onClick={() => void speak(read)}>
          <Volume2 className="size-4" /> {reply.length > 200 ? "First 200 chars" : "Read reply"} · {cost(read)}
        </Button>}
        {busy && <Button size="sm" onClick={() => { stop(); refresh(); }}><Square className="size-3" /> Stop</Button>}
      </div>
      <p role="status" className="mt-2 text-xs text-muted-foreground">{status} {seconds > 0 && `${seconds} s`}</p>
      {preview !== undefined && <div className="mt-2 space-y-2">
        <textarea aria-label="Edit transcript" dir="auto" className="w-full rounded-lg border bg-background p-2 text-sm" value={preview}
          onKeyDown={event => event.stopPropagation()} onChange={event => setPreview(event.target.value)} />
        <Button size="sm" disabled={!preview.trim() || busy} onClick={() => { insert(preview); close(); }}>Add to draft</Button>
        <Button size="sm" variant="ghost" onClick={close}>Discard</Button>
      </div>}
    </div>}
  </div>;
}
