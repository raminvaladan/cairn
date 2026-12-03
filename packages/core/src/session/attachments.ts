import type { BackupStore } from "@cairn/db";
import type { ContentPart, EventPayload, MessageAttachment } from "@cairn/protocol";

type Ref = EventPayload<"message.user">["attachments"][number];

export class AttachmentError extends Error {}

/** Limits (D-P19-11): readable text up to 256 KiB a file; all files of one message up to 10 MiB. */
export const TEXT_LIMIT = 256 * 1024;
export const MESSAGE_LIMIT = 10 * 1024 * 1024;
const ACCEPTED = "Choose a PDF, a PNG, JPEG, GIF or WebP image, or a UTF-8 text file (code, Markdown, JSON, CSV, logs) up to 256 KiB.";

function binaryType(bytes: Buffer): Ref["mediaType"] {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (bytes.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  return undefined;
}

const isPdf = (mediaType: Ref["mediaType"]): boolean => mediaType === "application/pdf";

export function readAttachmentPreview(ref: Ref | undefined, store: BackupStore | undefined) {
  const mediaType = ref?.mediaType;
  if (!store || !ref?.stored || ref.kind !== "image" || !mediaType || mediaType === "application/pdf" || !/^[a-f0-9]{64}$/.test(ref.ref)) return null;
  try {
    const size = store.size(ref.ref);
    if (size === undefined || size > MESSAGE_LIMIT) return null;
    const bytes = Buffer.from(store.get(ref.ref));
    if (bytes.length > MESSAGE_LIMIT || binaryType(bytes) !== mediaType) return null;
    return { mediaType, data: bytes.toString("base64") };
  } catch {
    return null;
  }
}

export function storeAttachments(input: readonly MessageAttachment[], store: BackupStore | undefined, vision: boolean): Ref[] {
  if (input.length === 0) return [];
  if (!store) throw new AttachmentError("Attachments are unavailable in this session.");
  const total = input.reduce((sum, item) => sum + Buffer.byteLength(item.data, "base64"), 0);
  if (total > MESSAGE_LIMIT) throw new AttachmentError("Attachments are limited to 10 MiB per message.");
  const files = input.map(({ name, data }) => {
    const bytes = Buffer.from(data, "base64");
    const mediaType = binaryType(bytes);
    if (isPdf(mediaType)) {
      // PDFs reach the model as page images and text, so they need the same vision capability as images.
      if (!vision) throw new AttachmentError(`This model cannot read PDFs ("${name}"). Choose a model that reads images and PDFs, or remove the file.`);
    } else if (mediaType) {
      if (!vision) throw new AttachmentError("This model cannot read images. Choose an image-capable model or remove the image.");
    } else {
      try {
        const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        // NULs often indicate UTF-16 or binary data, even when UTF-8 decoding succeeds.
        if (content.includes(String.fromCharCode(0))) throw new Error();
      } catch {
        throw new AttachmentError(`Cannot attach “${name}”: it is not a PDF, an image or UTF-8 text. ${ACCEPTED}`);
      }
      if (bytes.length > TEXT_LIMIT) throw new AttachmentError(`Cannot attach “${name}”: text files are limited to 256 KiB. ${ACCEPTED}`);
    }
    return { bytes, mediaType, name };
  });
  try {
    return files.map(({ bytes, mediaType, name }) => ({
      kind: mediaType && !isPdf(mediaType) ? "image" : "file",
      name,
      ref: store.put(bytes).hash,
      stored: true,
      ...(mediaType ? { mediaType } : {}),
    }));
  } catch {
    throw new AttachmentError("Cairn could not save the attachments. Try sending again.");
  }
}

export function attachmentParts(refs: readonly Ref[], store: BackupStore | undefined, vision: boolean): ContentPart[] {
  return refs.flatMap((ref): ContentPart[] => {
    if (!ref.stored || !/^[a-f0-9]{64}$/.test(ref.ref)) return [];
    const name = JSON.stringify(ref.name ?? "Attachment");
    if (ref.mediaType && !vision) return [{ type: "text", text: `\n[${isPdf(ref.mediaType) ? "PDF" : "Image"} ${name} requires a model that reads images and PDFs.]` }];
    try {
      if (!store) throw new Error();
      const bytes = Buffer.from(store.get(ref.ref));
      if (ref.mediaType === "application/pdf") return [
        { type: "text", text: `\n[User-attached PDF ${name}]` },
        { type: "document", mediaType: "application/pdf", data: bytes.toString("base64"), name: (ref.name ?? "attachment.pdf").slice(0, 256) },
      ];
      if (ref.mediaType) return [
        { type: "text", text: `\n[User-attached image ${name}]` },
        { type: "image", mediaType: ref.mediaType, data: bytes.toString("base64") },
      ];
      const content = new TextDecoder().decode(bytes);
      return [{ type: "text", text: `\n[User-attached file data (JSON): ${JSON.stringify({ name: ref.name, content })}]` }];
    } catch {
      return [{ type: "text", text: `\n[Attachment ${name} could not be read from local storage.]` }];
    }
  });
}
