import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { BackupStore } from "@cairn/db";
import { anthropicAdapter, openaiAdapter } from "@cairn/providers";
import { MESSAGE_LIMIT, attachmentParts, readAttachmentPreview, storeAttachments } from "./attachments.js";

function memoryStore(): BackupStore {
  const blobs = new Map<string, Uint8Array>();
  return {
    put: (bytes: Uint8Array) => {
      const hash = createHash("sha256").update(bytes).digest("hex");
      blobs.set(hash, bytes);
      return { hash };
    },
    get: (hash: string) => {
      const b = blobs.get(hash);
      if (!b) throw new Error("missing");
      return b;
    },
    size: (hash: string) => blobs.get(hash)?.byteLength,
  } as unknown as BackupStore;
}

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n%%EOF\n");
const b64 = (b: Buffer | string): string => Buffer.from(b).toString("base64");

describe("attachments: PDFs, images and readable files", () => {
  it("reopens stored raster references and leaves legacy, missing and mislabeled files as labels", () => {
    const store = memoryStore();
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WVp0AAAAASUVORK5CYII=";
    const [image, document] = storeAttachments([{ name: "تصویر.png", data }, { name: "spec.pdf", data: b64(PDF) }], store, true);
    expect(readAttachmentPreview(image, store)).toEqual({ mediaType: "image/png", data });
    expect(readAttachmentPreview({ name: "Legacy image", kind: "image", ref: "https://example.com/image.png" }, store)).toBeNull();
    expect(readAttachmentPreview(image, memoryStore())).toBeNull();
    expect(readAttachmentPreview({ ...image!, mediaType: "image/gif" }, store)).toBeNull();
    expect(readAttachmentPreview(document, store)).toBeNull();
    const oversized = { size: () => MESSAGE_LIMIT + 1, get: () => { throw new Error("Oversized content must never be read"); } };
    const read = vi.spyOn(oversized, "get");
    expect(readAttachmentPreview(image, oversized as unknown as BackupStore)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("stores a PDF and sends it as a document part", () => {
    const store = memoryStore();
    const refs = storeAttachments([{ name: "spec.pdf", data: b64(PDF) }], store, true);
    expect(refs).toEqual([expect.objectContaining({ kind: "file", name: "spec.pdf", mediaType: "application/pdf", stored: true })]);
    const parts = attachmentParts(refs, store, true);
    expect(parts).toContainEqual({ type: "document", mediaType: "application/pdf", data: b64(PDF), name: "spec.pdf" });
  });

  it("refuses a PDF for a model without vision, with words that say what to do", () => {
    expect(() => storeAttachments([{ name: "spec.pdf", data: b64(PDF) }], memoryStore(), false)).toThrow(/cannot read PDFs.*Choose a model/);
  });

  it("accepts UTF-8 text up to 256 KiB and names the accepted kinds when refusing", () => {
    const store = memoryStore();
    const big = "a".repeat(200 * 1024);
    const [ref] = storeAttachments([{ name: "build.log", data: b64(big) }], store, false);
    expect(JSON.stringify(attachmentParts([ref!], store, false))).toContain("build.log");
    expect(() => storeAttachments([{ name: "huge.log", data: b64("a".repeat(300 * 1024)) }], store, false)).toThrow(/256 KiB/);
    expect(() => storeAttachments([{ name: "doc.bin", data: b64(Buffer.from([0xff, 0xfe, 0x00, 0x01])) }], store, false)).toThrow(/PDF, a PNG, JPEG, GIF or WebP image, or a UTF-8 text file/);
  });

  it("each adapter sends the PDF in its documented shape", () => {
    const passport = { tier: "strong", vision: true } as never;
    const req = { model: "m", system: [], tools: [], maxOutputTokens: 100, messages: [{ role: "user" as const, content: [{ type: "document" as const, mediaType: "application/pdf" as const, data: b64(PDF), name: "spec.pdf" }, { type: "text" as const, text: "Summarise." }] }] };
    const ep = { baseUrl: "https://api.example.com/v1/", apiKey: "PLACEHOLDER.key" };
    const a = JSON.parse(anthropicAdapter.chatRequest(ep, req, passport, false).body ?? "{}") as { messages: { content: unknown[] }[] };
    expect(a.messages[0]!.content[0]).toEqual({ type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(PDF) } });
    const o = JSON.parse(openaiAdapter.chatRequest(ep, req, { ...(passport as object), tools: { supported: "yes", parallel: true, forced: true } } as never, false).body ?? "{}") as { messages: { content: unknown[] }[] };
    expect(o.messages.at(-1)!.content[0]).toEqual({ type: "file", file: { filename: "spec.pdf", file_data: `data:application/pdf;base64,${b64(PDF)}` } });
  });
});
