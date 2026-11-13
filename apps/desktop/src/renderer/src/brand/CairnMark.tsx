import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cx, prefersReducedMotion } from "../ui/presence";
import { MARK_STONES, MARK_STONES_MEDIUM, MARK_STONES_SMALL, MARK_VIEWBOX } from "./mark-geometry";
import { useMotionSlot, useOnScreen } from "./motion";

/** The motions of the mark (styles/brand.css, D-P2b-10). Without one, the mark is still. */
export type MarkMotion = "opening" | "loading" | "thinking" | "working" | "waiting" | "done" | "failed" | "empty";

const LOOPS: ReadonlySet<MarkMotion> = new Set(["loading", "thinking", "working", "waiting", "empty"]);
/** Longer than any one cycle or once-motion: the bound on waiting for a motion to come to rest. */
const SETTLE_LIMIT_MS = 6500;

/**
 * The true stones have about a unit between them, under a pixel below ~100 px tall, so smaller marks use geometry with
 * a clear gap between stones (mark-geometry.ts, generated): SMALL under 40 px, MEDIUM under 120 px.
 */
function stonesFor(size: number) {
  return size < 40 ? MARK_STONES_SMALL : size < 120 ? MARK_STONES_MEDIUM : MARK_STONES;
}

/**
 * The cairn mark, in the colour of the text around it (`currentColor`), at `size` px tall. With `state` it moves
 * (opening, loading, thinking, working, waiting, done, failed, empty); one component wherever the frame needs it.
 *
 * - Exclusive by default: in the frame only one mark moves at a time (brief: a moving logo in two places is noise).
 * - Paused while off screen or while the window is hidden; under reduced motion it never moves.
 * - A motion is never cut: when `state` changes, a loop finishes its current cycle and a once-motion plays to its
 *   end, both at rest, before the next state starts.
 */
export function CairnMark({
  size,
  state,
  label,
  exclusive = true,
  priority = 1,
  replay = 0,
  onSettled,
  restAfter,
  className,
}: {
  /** Height in px. */
  size: number;
  state?: MarkMotion | undefined;
  /** A name for assistive technology; without one the mark is decorative (hidden from it). */
  label?: string | undefined;
  /** False for the gallery's specimens, which may move side by side. */
  exclusive?: boolean;
  /** The launch opening outranks a state indicator. */
  priority?: number;
  /** Change it to play the motion again (gallery). */
  replay?: number;
  /** Called when a once-motion (opening, done, failed) has come to rest. */
  onSettled?: (() => void) | undefined;
  /**
   * For a loop that waits on the person (empty, waiting): play this many cycles, then rest at the end of the last one.
   * A loop left running composites every frame in the renderer and the GPU process for as long as nobody looks (P7,
   * D-P7-08); the word beside the mark still says the state.
   */
  restAfter?: number | undefined;
  className?: string | undefined;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const stones = stonesFor(size);
  const stone = (name: string) => stones.find((s) => s.name === name)?.d ?? "";
  const onScreen = useOnScreen(ref);
  const [reduced] = useState(prefersReducedMotion);
  // A once-motion that has played for this state and replay count does not ask to move again.
  const key = `${state ?? ""}:${replay}`;
  const [settledKey, setSettledKey] = useState<string | undefined>(undefined);
  const wants = state !== undefined && !reduced && settledKey !== key;
  const holds = useMotionSlot(exclusive && wants && onScreen, priority);
  const desired: MarkMotion | undefined = wants && (holds || !exclusive) ? state : undefined;

  // What is shown lags what is wanted until the motion on screen comes to rest.
  const [shown, setShown] = useState<MarkMotion | undefined>(desired);
  const [shownKey, setShownKey] = useState(key);
  useLayoutEffect(() => {
    if (desired === shown && shownKey === key) return;
    const svg = ref.current;
    const running = svg ? svg.getAnimations({ subtree: true }).filter((a) => a.playState === "running") : [];
    if (desired === shown && shownKey !== key) {
      // Replay: start the same motion again from its beginning, delays included.
      for (const a of svg?.getAnimations({ subtree: true }) ?? []) {
        a.currentTime = 0;
        a.play();
      }
      setShownKey(key);
      return;
    }
    if (!shown || running.length === 0) {
      setShown(desired);
      setShownKey(key);
      return;
    }
    if (LOOPS.has(shown)) {
      for (const a of running) {
        const iteration = a.effect?.getComputedTiming().currentIteration ?? 0;
        a.effect?.updateTiming({ iterations: (iteration ?? 0) + 1 });
      }
    }
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(timer);
      setShown(desired);
      setShownKey(key);
    };
    const timer = window.setTimeout(finish, SETTLE_LIMIT_MS);
    void Promise.allSettled(running.map((a) => a.finished)).then(finish);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [desired, shown, key, shownKey]);

  // A waiting loop rests after `restAfter` cycles: the CSS animation's count is set once it has started.
  useEffect(() => {
    if (!restAfter || !shown || !LOOPS.has(shown)) return;
    const svg = ref.current;
    if (!svg) return;
    const frame = requestAnimationFrame(() => {
      for (const a of svg.getAnimations({ subtree: true })) a.effect?.updateTiming({ iterations: restAfter });
    });
    return () => cancelAnimationFrame(frame);
  }, [shown, key, restAfter]);

  // A once-motion reports when it has come to rest, and gives up the slot.
  const latestSettled = useRef(onSettled);
  useLayoutEffect(() => {
    latestSettled.current = onSettled;
  });
  useEffect(() => {
    if (!shown || LOOPS.has(shown)) return;
    const svg = ref.current;
    if (!svg) return;
    let cancelled = false;
    const done = () => {
      if (cancelled) return;
      cancelled = true;
      setSettledKey(key);
      latestSettled.current?.();
    };
    const timer = window.setTimeout(done, SETTLE_LIMIT_MS);
    // Read the animations after the browser has started them.
    const frame = requestAnimationFrame(() => {
      void Promise.allSettled(svg.getAnimations({ subtree: true }).map((a) => a.finished)).then(() => {
        window.clearTimeout(timer);
        done();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [shown, key]);

  return (
    <svg
      ref={ref}
      viewBox={`0 0 ${MARK_VIEWBOX.width} ${MARK_VIEWBOX.height}`}
      width={(size * MARK_VIEWBOX.width) / MARK_VIEWBOX.height}
      height={size}
      fill="currentColor"
      className={cx("cairn-mark", className)}
      data-motion={shown}
      data-paused={onScreen ? undefined : ""}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <g className="cairn-stack">
        <path className="cairn-stone" data-stone="base" d={stone("base")} />
        <g className="cairn-lift" data-from="lower">
          <path className="cairn-stone" data-stone="lower" d={stone("lower")} />
          <g className="cairn-lift" data-from="upper">
            <path className="cairn-stone" data-stone="upper" d={stone("upper")} />
            <g className="cairn-lift" data-from="top">
              <path className="cairn-stone" data-stone="top" d={stone("top")} />
            </g>
          </g>
        </g>
      </g>
    </svg>
  );
}

/** The mark, then the words "Cairn Code" in Geist: the app's name wherever it is shown. */
export function Wordmark({
  as: Tag = "h1",
  opening = false,
  onOpened,
  className,
}: {
  as?: "h1" | "h2" | "span";
  /** Play the opening (once, at launch). */
  opening?: boolean;
  onOpened?: () => void;
  className?: string;
}) {
  return (
    <Tag className={cx("flex shrink-0 items-center gap-2 text-[14px] font-semibold tracking-[-0.02em] whitespace-nowrap", className)}>
      <CairnMark size={17} state={opening ? "opening" : undefined} priority={2} onSettled={onOpened} />
      <span>Cairn Code</span>
    </Tag>
  );
}
