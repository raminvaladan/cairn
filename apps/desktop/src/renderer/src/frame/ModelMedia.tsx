import { useEffect, useState } from "react";
import type { GeneratedMedia } from "@cairn/protocol";
import { useLive } from "../live/store";
import { ImagePreview } from "../ui/image-preview";

type MediaState = { src: string } | { error: string };

export function ModelMedia({ sessionId, part }: { sessionId: string; part: GeneratedMedia }) {
  const store = useLive();
  const [state, setState] = useState<MediaState>();
  const [decodeError, setDecodeError] = useState(false);
  const [metadataLoaded, setMetadataLoaded] = useState(false);
  const video = part.mediaType.startsWith("video/");
  const label = video ? "Generated video" : "Generated image";

  useEffect(() => {
    let active = true;
    let blobUrl: string | undefined;
    setState(undefined);
    setDecodeError(false);
    setMetadataLoaded(false);
    async function load() {
      try {
        const { data } = await store.op({ op: "media", sessionId, hash: part.hash });
        if (!active) return;
        if (!data) {
          setState({ error: "This media is no longer available locally." });
          return;
        }
        if (video) {
          blobUrl = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (character) => character.charCodeAt(0))], { type: part.mediaType }));
          setState({ src: blobUrl });
        } else {
          setState({ src: `data:${part.mediaType};base64,${data}` });
        }
      } catch {
        if (active) setState({ error: "Could not load the generated media." });
      }
    }
    void load();
    return () => {
      active = false;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [store, sessionId, part.hash, part.mediaType, video]);

  if (!state) return <p role="status" className="my-2 w-full max-w-[26rem]">Loading {video ? "video" : "image"}…</p>;
  if ("error" in state || decodeError) return <p role="status" className="my-2 w-full max-w-[26rem]">{"error" in state ? state.error : `${label} is damaged or uses an unsupported format.`}</p>;
  if (video) {
    return (
      <figure className="my-2 w-full max-w-[26rem]">
        <video aria-label={label} controls playsInline preload="metadata" src={state.src}
          onLoadedMetadata={() => setMetadataLoaded(true)} onError={() => setDecodeError(true)}
          className="block aspect-video h-auto w-full rounded-lg bg-black object-contain" />
        {!metadataLoaded && <figcaption role="status" className="mt-1 text-xs text-muted-foreground">Loading video metadata…</figcaption>}
      </figure>
    );
  }
  return <ImagePreview label={label} state={state} variant="generated" />;
}
