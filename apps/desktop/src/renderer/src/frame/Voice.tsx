import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Mic, Square, Volume2, X } from "lucide-react";
import { Announcements, acceptsTranscript, voiceControl, type Notice } from "./voiceSession";
import type { LiveStore } from "../live/store";
import { Button, IconButton } from "../ui/controls";

type Quote = Awaited<ReturnType<typeof options>>[number];
type Props = {
  lessonSearch?: boolean;
  op: LiveStore["op"];
  disabled: boolean;
  canDictate: boolean;
  sessionId: string | undefined;
  agents: { id: string; title: string }[] | undefined;
  onAgent: ((id: string) => void) | undefined;
  current: Notice;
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

export function Voice({ op, disabled, canDictate, sessionId, agents, onAgent, current, reply, insert, lessonSearch }: Props) {
  const [open, setOpen] = useState(false);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState<{ text: string; sessionId: string | undefined }>();
  const [subscription, setSubscription] = useState<{ events: Announcements; cap: Quote }>();
  const [quiet, setQuiet] = useState(false);
  const [handsFree, setHandsFree] = useState(false);
  const [listening, setListening] = useState(false);
  const [offline, setOffline] = useState(false);
  const [coreReady, setCoreReady] = useState(true);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const generation = useRef(0);
  const cleanup = useRef<() => void>(() => {});
  const finish = useRef<(() => void) | undefined>(undefined);
  const active = useRef(false);
  const recording = useRef(false);

  function stop() {
    generation.current++;
    cleanup.current();
    cleanup.current = () => {};
    finish.current = undefined;
    active.current = false;
    recording.current = false;
    setListening(false);
    setBusy(false);
    setSeconds(0);
    setStatus("");
  }

  function close() {
    stop();
    setSubscription(undefined);
    setHandsFree(false);
    setQuiet(false);
    setOpen(false);
    setPreview(undefined);
    setQuotes([]);
  }

  useLayoutEffect(() => {
    const interrupt = () => close();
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

  useLayoutEffect(() => {
    const bridge = window.cairn;
    if (!bridge) return;
    const core = bridge.onCoreStatus(status => {
      setCoreReady(status.state === "ready");
      if (status.state !== "ready") close();
    });
    const connection = bridge.connection.onStatus(status => {
      const lost = status.asleep || status.internet === "down";
      if (lost) close();
      setOffline(lost);
    });
    return () => { core(); connection(); };
  }, []);

  useLayoutEffect(() => {
    if (disabled || offline || !coreReady) close();
    else if (!canDictate) {
      if (recording.current) stop();
      setPreview(undefined);
    }
  }, [disabled, offline, coreReady, canDictate]);

  useEffect(() => {
    if (!subscription || !sessionId || !open || !coreReady) return;
    // Wait for the current announcement to finish, then consider only the latest state.
    if (busy && active.current && !recording.current && !quiet) return;
    const text = subscription.events.next(sessionId, current,
      !quiet && !active.current && !disabled && !offline && document.hasFocus() && !document.hidden);
    if (text) void speak(subscription.cap, text, true);
  }, [subscription, sessionId, current, quiet, disabled, offline, open, busy, coreReady]);

  async function show() {
    if (open) return close();
    if (!document.hasFocus() || document.hidden || !coreReady) return;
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
    setSubscription(undefined);
    refresh();
    const name = error instanceof Error ? error.name : "";
    setStatus(name === "NotAllowedError" ? "Microphone blocked. Check system permissions or type below."
      : name === "NotFoundError" || name === "NotReadableError" ? "Microphone unavailable. You can type below."
      : "Voice unavailable. Check your plan, budget or connection, or type below.");
  }

  async function record(quote: Quote) {
    if (!document.hasFocus() || document.hidden || !canDictate) return;
    stop();
    const id = generation.current;
    setBusy(true);
    active.current = true;
    recording.current = true;
    setListening(true);
    setStatus("Waiting for microphone…");
    finish.current = stop;
    try {
      const fresh = await options(op);
      if (id !== generation.current) return;
      setQuotes(fresh);
      const next = fresh.find(q => q.feature === "hear");
      if (!next?.available || next.currency !== quote.currency || next.maximum > quote.maximum || next.version !== quote.version)
        throw new Error("Voice quote changed");
      quote = next;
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
        active.current = true;
        recording.current = true;
        setStatus(`Transcribing ${(count / rate).toFixed(1)} s…`);
        void op({ op: "upfork.voice", quote, wav: wav(samples.subarray(0, count)) }).then(({ output }) => {
          if (request !== generation.current) return;
          stop();
          refresh();
          if ("text" in output && output.text.trim()) {
            const control = handsFree && voiceControl(output.text);
            if (control === "quiet" || control === "stop") {
              setQuiet(true);
              if (control === "stop") {
                setSubscription(undefined);
                setHandsFree(false);
              }
              setStatus(output.text);
              return;
            }
            setPreview({ text: output.text, sessionId });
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
      setStatus(handsFree ? "Listening · Finish to transcribe" : "Listening · Release to transcribe");
      await context.resume();
    } catch (error) {
      failed(id, error);
    }
  }

  async function speak(quote: Quote, message: string, automatic = false) {
    if (!message || quiet || !document.hasFocus() || document.hidden) return;
    stop();
    const id = generation.current;
    setBusy(true);
    active.current = true;
    setStatus("Preparing audio…");
    try {
      if (automatic) {
        const fresh = await options(op);
        if (generation.current !== id) return;
        setQuotes(fresh);
        const next = fresh.find(q => q.feature === "speak");
        if (!next?.available || next.currency !== quote.currency || next.maximum > quote.maximum)
          throw new Error("Voice quote changed");
        quote = next;
      }
      const { output } = await op({ op: "upfork.voice", quote, text: message.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "") });
      if (id !== generation.current) return;
      if (document.hidden || !document.hasFocus()) return close();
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
      setStatus(automatic ? message : "Reading aloud");
      await audio.play();
    } catch (error) {
      failed(id, error);
    }
  }

  const hear = quotes.find(q => q.feature === "hear");
  const read = quotes.find(q => q.feature === "speak");
  const cost = (quote: Quote) => `≤ ${quote.maximum} ${quote.currency}`;
  return <div className="relative">
    <IconButton size="sm" label="Voice" aria-expanded={open} disabled={disabled || offline || !coreReady} onClick={() => void show()}>
      <Mic className="size-4" aria-hidden />
    </IconButton>
    {open && <div role="group" aria-label="Voice" className={lessonSearch ? "absolute top-full right-0 z-30 mt-2 w-[min(360px,75vw)] rounded-xl border bg-card p-3 shadow-lg" : "absolute bottom-full -left-9 z-30 mb-2 w-[min(360px,75vw)] rounded-xl border bg-card p-3 shadow-lg"}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Voice · UpFork sandbox</span>
        <IconButton size="sm" label="Close voice" onClick={close}><X className="size-4" /></IconButton>
      </div>
      <p className="mb-2 text-xs text-muted-foreground">Audio or reply text goes to UpFork. Stopping after release may still use budget.</p>
      {quotes.map(q => <p key={q.feature} className="mb-1 text-xs text-muted-foreground">
        {q.feature === "hear" ? "Dictation" : "Read aloud"} · {q.remaining} s left under account limits
        {!q.available && " · Budget exhausted"}
      </p>)}
      {sessionId && agents && <label className="flex items-center gap-2 text-xs">
        Agent
        <select className="min-w-0 flex-1 rounded border bg-background p-1" value={sessionId}
          disabled={agents.length < 2 || !onAgent}
          onChange={event => {
            const id = event.target.value;
            if (id !== sessionId && agents.some(agent => agent.id === id)) {
              close();
              onAgent?.(id);
            }
          }}>
          {agents.map(agent => <option key={agent.id} value={agent.id}>
            {agent.title} · {agent.id.slice(-6)}
          </option>)}
        </select>
      </label>}
      <div className="my-2 space-y-1 text-xs">
        {sessionId && read && <label className="block">
          <input type="checkbox" checked={!!subscription} disabled={!subscription && (!read.available || busy)}
            onChange={event => {
              if (event.target.checked) setSubscription({ events: new Announcements(sessionId, current), cap: read });
              else { if (!recording.current) stop(); setSubscription(undefined); }
            }} /> Speak status, completion, errors and questions · {cost(subscription?.cap ?? read)} each
        </label>}
        <label className="block"><input type="checkbox" checked={quiet} onChange={event => {
          if (event.target.checked && !recording.current) stop();
          setQuiet(event.target.checked);
        }} /> Quiet mode</label>
        {hear && <label className="block"><input type="checkbox" checked={handsFree} disabled={recording.current}
          onChange={event => setHandsFree(event.target.checked)} /> Hands-free · one recording up to 15 s</label>}
        {handsFree && <p>Say “voice quiet” or “stop voice” during recording. Review other speech before sending.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {hear && canDictate && preview === undefined && handsFree && <Button size="sm"
          disabled={!hear.available || (recording.current && !listening)}
          onClick={() => listening ? finish.current?.() : void record(hear)}>
          {listening ? "Finish" : `Listen · ${cost(hear)}`}
        </Button>}
        {hear && canDictate && preview === undefined && !handsFree && <button type="button" className="flex touch-none select-none items-center gap-1 rounded-lg border px-2 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
          disabled={!hear.available}
          onPointerDown={event => {
            if (event.button !== 0 || recording.current) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            void record(hear);
          }}
          onBlur={() => { if (finish.current) stop(); }}
          onPointerUp={() => finish.current?.()} onPointerCancel={stop}
          onLostPointerCapture={() => { if (finish.current) stop(); }}
          onKeyDown={event => {
            if (event.key !== " " && event.key !== "Enter") return;
            event.preventDefault();
            if (!event.repeat && !recording.current) void record(hear);
          }}
          onKeyUp={event => {
            if (event.key === " " || event.key === "Enter") {
              event.preventDefault();
              finish.current?.();
            }
          }}>
          <Mic className="size-4" /> Hold · 15 s · {cost(hear)}
        </button>}
        {read && reply?.trim() && <Button size="sm" disabled={busy || quiet || !read.available} onClick={() => void speak(read, reply)}>
          <Volume2 className="size-4" /> {reply.length > 200 ? "First 200 chars" : "Read reply"} · {cost(read)}
        </Button>}
        {busy && <Button size="sm" onClick={() => { stop(); setSubscription(undefined); refresh(); }}><Square className="size-3" /> Stop</Button>}
      </div>
      <p role="status" className="mt-2 text-xs text-muted-foreground">{status} {seconds > 0 && `${seconds} s`}</p>
      {preview !== undefined && <div className="mt-2 space-y-2">
        <textarea aria-label="Edit transcript" dir="auto" className="w-full rounded-lg border bg-background p-2 text-sm" value={preview.text}
          onKeyDown={event => event.stopPropagation()} onChange={event => setPreview({ ...preview, text: event.target.value })} />
        <p className="text-xs">Review and send from the composer. Approve tools separately on screen.</p>
        <Button size="sm" disabled={!preview.text.trim() || recording.current} onClick={() => {
          if (!acceptsTranscript(preview.sessionId, sessionId, canDictate && !disabled && !offline)) return;
          insert(preview.text);
          setPreview(undefined);
          stop();
        }}>Add to draft</Button>
        <Button size="sm" variant="ghost" onClick={() => setPreview(undefined)}>Discard</Button>
      </div>}
    </div>}
  </div>;
}
