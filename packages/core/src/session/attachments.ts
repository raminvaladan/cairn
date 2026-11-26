import type { BackupStore } from "@cairn/db";
import type { ContentPart, EventPayload, MessageAttachment } from "@cairn/protocol";

type Ref = EventPayload<"message.user">["attachments"][number];

export class AttachmentError extends Error {}

function imageType(bytes: Buffer): Ref["mediaType"] {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return undefined;
}

export function storeAttachments(input: readonly MessageAttachment[], store: BackupStore | undefined, vision: boolean): Ref[] {
  if (input.length === 0) return [];
  if (!store) throw new AttachmentError("Attachments are unavailable in this session.");
  const total = input.reduce((sum, item) => sum + Buffer.byteLength(item.data, "base64"), 0);
  if (total > 3 * 1024 * 1024) throw new AttachmentError("Attachments are limited to 3 MiB per message.");
  const files = input.map(({ name, data }) => {
    const bytes = Buffer.from(data, "base64");
    const mediaType = imageType(bytes);
    if (mediaType) {
      if (!vision) throw new AttachmentError("This model cannot read images. Choose an image-capable model or remove the image.");
    } else {
      try {
        const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        // NULs often indicate UTF-16 or binary data, even when UTF-8 decoding succeeds.
        if (bytes.length > 64 * 1024 || content.includes(String.fromCharCode(0))) throw new Error();
      } catch {
        throw new AttachmentError(`Cannot attach “${name}”. Choose a PNG, JPEG, GIF, WebP, or UTF-8 text file up to 64 KiB.`);
      }
    }
    return { bytes, mediaType, name };
  });
  try {
    return files.map(({ bytes, mediaType, name }) => ({
      kind: mediaType ? "image" : "file",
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
    if (ref.mediaType && !vision) return [{ type: "text", text: `\n[Image ${name} requires an image-capable model.]` }];
    try {
      if (!store) throw new Error();
      const bytes = Buffer.from(store.get(ref.ref));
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
