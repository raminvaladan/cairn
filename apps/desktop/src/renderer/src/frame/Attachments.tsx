import { FileText, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { EventPayload } from "@cairn/protocol";
import { useLive } from "../live/store";
import { IconButton } from "../ui/controls";
import { ImagePreview, type ImagePreviewState } from "../ui/image-preview";

type AttachmentRef = EventPayload<"message.user">["attachments"][number];
const RASTER_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/** Match the raster formats accepted by the core. File pickers sometimes leave the MIME type blank. */
function draftMediaType(file: File): string | undefined {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return Object.values(RASTER_TYPES).find(type => type === file.type) ?? (
    Object.hasOwn(RASTER_TYPES, extension) ? RASTER_TYPES[extension] : undefined
  );
}

function FileLabel({ name, kind }: { name: string; kind: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 px-2 py-1 text-xs">
      <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 text-muted-foreground">{kind}</span>
      <bdi className="truncate" title={name}>{name}</bdi>
    </span>
  );
}

function DraftImage({ file, mediaType }: { file: File; mediaType: string }) {
  const [preview, setPreview] = useState<{ file: File; state: ImagePreviewState }>();
  useEffect(() => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") return;
      const data = reader.result.slice(reader.result.indexOf(",") + 1);
      setPreview({ file, state: { src: `data:${mediaType};base64,${data}` } });
    };
    reader.onerror = () => setPreview({ file, state: { error: "Could not read the image. Remove it and attach it again." } });
    reader.readAsDataURL(file);
    return () => {
      reader.onload = null;
      reader.onerror = null;
      if (reader.readyState === FileReader.LOADING) reader.abort();
    };
  }, [file, mediaType]);
  return <ImagePreview label={file.name} state={preview?.file === file ? preview.state : undefined} />;
}

export function DraftAttachment({ file, disabled, onRemove }: { file: File; disabled: boolean; onRemove: () => void }) {
  const mediaType = draftMediaType(file);
  const kind = file.type === "application/pdf" || /\.pdf$/i.test(file.name) ? "PDF" : file.type.startsWith("text/") ? "Text" : "File";
  return (
    <li className="flex min-w-0 max-w-full self-start items-start gap-1 rounded-lg border p-1">
      {mediaType ? <DraftImage file={file} mediaType={mediaType} /> : <FileLabel name={file.name} kind={kind} />}
      <IconButton size="sm" label={`Remove ${file.name}`} disabled={disabled} onClick={onRemove}>
        <X aria-hidden className="size-3" />
      </IconButton>
    </li>
  );
}

function SentImage({ sessionId, seq, index, label }: { sessionId: string; seq: number; index: number; label: string }) {
  const store = useLive();
  const [state, setState] = useState<ImagePreviewState>();
  useEffect(() => {
    let active = true;
    const unavailable = () => {
      if (active) setState({ error: "Image preview is unavailable in local storage." });
    };
    void store.op({ op: "attachment.image", sessionId, seq, index }).then(({ preview }) => {
      if (!preview) unavailable();
      else if (active) setState({ src: `data:${preview.mediaType};base64,${preview.data}` });
    }, unavailable);
    return () => { active = false; };
  }, [store, sessionId, seq, index]);
  return <ImagePreview label={label} state={state} />;
}

export function SentAttachments({ files, sessionId, seq }: { files: readonly AttachmentRef[]; sessionId: string; seq: number }) {
  return (
    <ul aria-label="Attachments" className="mt-2 flex flex-wrap gap-1.5">
      {files.map((file, index) => {
        const label = file.name ?? "Attachment";
        const kind = file.mediaType === "application/pdf" ? "PDF" : file.kind === "image" ? "Image" : file.kind === "folder" ? "Folder" : file.kind === "url" ? "Link" : "File";
        return (
          <li key={`${sessionId}:${seq}:${index}`} className="min-w-0 max-w-full rounded-lg border p-1">
            {file.kind === "image" && file.stored && file.mediaType && file.mediaType !== "application/pdf"
              ? <SentImage sessionId={sessionId} seq={seq} index={index} label={label} />
              : <FileLabel name={label} kind={kind} />}
          </li>
        );
      })}
    </ul>
  );
}
