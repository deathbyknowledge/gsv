import { fitMarkdownToLimit, splitMarkdownParagraphs, splitTextAtLimit } from "../../shared/src/paragraph-messages";
import { renderPlainText } from "../../shared/src/plain-text";
import { SENDBLUE_TEXT_LIMIT } from "./sendblue-api";
import type { AdapterMedia } from "./types";

/** One message Sendblue sends: words, or the attachment at `media` in the delivery's list. */
export type IMessagePart = { content: string } | { media: number };

/** The extension Sendblue needs on a file whose name has none, by its type. */
const EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/x-caf": "caf",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/vcard": "vcf",
  "application/zip": "zip",
} satisfies Record<string, string>;

/**
 * One delivery as the messages that carry it: the words first, then each attachment on its own,
 * as Sendblue sends one attachment per message.
 */
export function composeIMessageParts(input: { text: string; media: number; paragraphs: boolean }): IMessagePart[] {
  const texts = input.text.trim() ? imessageTextMessages(input.text, input.paragraphs) : [];
  return [
    ...texts.map((content) => ({ content })),
    ...Array.from({ length: input.media }, (_, media) => ({ media })),
  ];
}

/**
 * Ship's Markdown as plain-text messages. A person reads a short first paragraph before the rest,
 * and every message counts toward the line's sending rate, so the first paragraph goes alone and
 * the rest together, with a code block alone so it copies whole.
 */
export function imessageTextMessages(markdown: string, paragraphs = true): string[] {
  const pieces = (paragraphs ? splitMarkdownParagraphs(markdown, "lead") : [markdown])
    .flatMap((paragraph) => fitMarkdownToLimit(paragraph, renderPlainText, SENDBLUE_TEXT_LIMIT))
    // Sendblue may count UTF-16 units, which a long run of emoji doubles.
    .flatMap(({ rendered }) => rendered.length <= SENDBLUE_TEXT_LIMIT ? [rendered] : splitTextAtLimit(rendered, SENDBLUE_TEXT_LIMIT / 2));
  return pieces.length > 0 ? pieces : splitTextAtLimit(renderPlainText(markdown) || markdown, SENDBLUE_TEXT_LIMIT / 2);
}

/**
 * The name an attachment is uploaded under. Sendblue sends a file only from an address that ends
 * in its extension, so a name without one gets the extension its type implies.
 */
export function uploadFilename(media: Pick<AdapterMedia, "type" | "mimeType" | "filename">): string {
  const name = (media.filename ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "").slice(-120);
  if (/\.[A-Za-z0-9]{2,5}$/.test(name)) return name;
  const mimeType = media.mimeType.split(";", 1)[0]!.trim().toLowerCase();
  const extension = Object.entries(EXTENSIONS).find(([known]) => known === mimeType)?.[1] ?? "bin";
  return `${name || media.type}.${extension}`;
}
