import {
  bundleAdapterMedia,
  SAFE_MATERIALIZED_MEDIA_PART_BYTES,
  type AdapterMediaBundle,
} from "../../shared/src/media-body";
import type { AdapterMedia, BinaryBody } from "./types";

/** What a file's extension says it is, as Sendblue names files by their extension. */
const EXTENSIONS = {
  jpg: { type: "image", mimeType: "image/jpeg" },
  jpeg: { type: "image", mimeType: "image/jpeg" },
  png: { type: "image", mimeType: "image/png" },
  gif: { type: "image", mimeType: "image/gif" },
  heic: { type: "image", mimeType: "image/heic" },
  heif: { type: "image", mimeType: "image/heif" },
  webp: { type: "image", mimeType: "image/webp" },
  tif: { type: "image", mimeType: "image/tiff" },
  tiff: { type: "image", mimeType: "image/tiff" },
  mp4: { type: "video", mimeType: "video/mp4" },
  m4v: { type: "video", mimeType: "video/x-m4v" },
  mov: { type: "video", mimeType: "video/quicktime" },
  "3gp": { type: "video", mimeType: "video/3gpp" },
  // A voice message recorded in Messages is a Core Audio file.
  caf: { type: "audio", mimeType: "audio/x-caf" },
  m4a: { type: "audio", mimeType: "audio/mp4" },
  mp3: { type: "audio", mimeType: "audio/mpeg" },
  aac: { type: "audio", mimeType: "audio/aac" },
  amr: { type: "audio", mimeType: "audio/amr" },
  wav: { type: "audio", mimeType: "audio/wav" },
  opus: { type: "audio", mimeType: "audio/opus" },
  pdf: { type: "document", mimeType: "application/pdf" },
  txt: { type: "document", mimeType: "text/plain" },
  csv: { type: "document", mimeType: "text/csv" },
  vcf: { type: "document", mimeType: "text/vcard" },
  zip: { type: "document", mimeType: "application/zip" },
  docx: { type: "document", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  xlsx: { type: "document", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  pptx: { type: "document", mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  pages: { type: "document", mimeType: "application/vnd.apple.pages" },
  numbers: { type: "document", mimeType: "application/vnd.apple.numbers" },
  key: { type: "document", mimeType: "application/vnd.apple.keynote" },
} satisfies Record<string, { type: AdapterMedia["type"]; mimeType: string }>;

const LABELS = {
  image: "[Image]",
  video: "[Video]",
  audio: "[Voice message]",
  document: "[File]",
} satisfies Record<AdapterMedia["type"], string>;

export type IMessageInboundMediaSource = {
  type: AdapterMedia["type"];
  url: string;
  mimeType: string;
  filename: string;
};

/** The file a message carries, from the CDN address Sendblue gives, and the words that stand in for it. */
export function imessageMediaFromUrl(value: string, messageHandle: string): { source: IMessageInboundMediaSource; label: string } | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const name = safeFilename(decodeSegment(url.pathname.split("/").at(-1) ?? ""));
  const extension = name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : "";
  const known = Object.entries(EXTENSIONS).find(([name]) => name === extension)?.[1];
  const type = known?.type ?? "document";
  const filename = name || `imessage-${type}-${messageHandle.slice(0, 36)}${extension ? `.${extension}` : ""}`;
  const label = type === "document" ? `[File: ${filename}]` : LABELS[type];
  return { source: { type, url: url.href, mimeType: known?.mimeType ?? "application/octet-stream", filename }, label };
}

/** Fetches a message's file and packs it as one frame body; null when it is too large to carry. */
export async function loadIMessageInboundMedia(
  source: IMessageInboundMediaSource,
  download: (url: string, maxBytes: number) => Promise<{ body: BinaryBody & { length: number }; mimeType?: string }>,
): Promise<AdapterMediaBundle> {
  const { body, mimeType } = await download(source.url, SAFE_MATERIALIZED_MEDIA_PART_BYTES);
  const declared = mimeType?.split(";", 1)[0]!.trim().toLowerCase() ?? "";
  // The CDN may label any file as a generic download; the extension then says more.
  const specific = declared && declared !== "application/octet-stream" && declared !== "binary/octet-stream";
  const media: AdapterMedia = {
    type: source.type,
    mimeType: specific ? declared.slice(0, 255) : source.mimeType,
    filename: source.filename,
    size: body.length,
  };
  return await bundleAdapterMedia([{ media, body }]);
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function safeFilename(name: string): string {
  return name.replace(/[\p{Cc}/\\]/gu, "_").trim().slice(0, 255);
}
