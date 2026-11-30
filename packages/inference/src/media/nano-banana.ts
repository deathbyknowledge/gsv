import type { JsonObject, JsonValue } from "@humansandmachines/gsv/protocol";
import * as z from "zod/mini";

/** A Google model that Cloudflare serves through the Workers AI binding, paid from AI Gateway credits. */
export const NANO_BANANA_IMAGE_MODEL = "google/nano-banana-2.1";

// The provider bills a generated image by its output tokens.
const SIZE_OUTPUT_TOKENS = { "1K": 1_120, "2K": 1_680, "4K": 3_780 } as const;
const ASPECTS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"] as const;
const FORMATS = new Map([["png", "png"], ["jpeg", "jpg"]]);
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

const sizeSchema = z.enum(["1K", "2K", "4K"]);
const aspectSchema = z.enum(ASPECTS);
const responseSchema = z.object({
  state: z.optional(z.string()),
  result: z.optional(z.object({ image: z.optional(z.string()) })),
});

type NanoBananaOptions = { prompt: string; size?: string; aspect?: string; format?: string };

export function nanoBananaOutputTokens(size: string | undefined): number {
  return SIZE_OUTPUT_TOKENS[imageSize(size)];
}

export function nanoBananaInput(request: NanoBananaOptions): JsonObject {
  const input: JsonObject = { prompt: request.prompt, resolution: imageSize(request.size) };
  if (request.aspect !== undefined) {
    const aspect = aspectSchema.safeParse(request.aspect.trim());
    if (!aspect.success) throw new Error(`Image aspect must be one of ${ASPECTS.join(", ")}`);
    input.aspect_ratio = aspect.data;
  }
  if (request.format !== undefined) {
    const format = FORMATS.get(request.format);
    if (!format) throw new Error(`${NANO_BANANA_IMAGE_MODEL} generates png or jpeg, not ${request.format}`);
    input.output_format = format;
  }
  return input;
}

/** The binding answers with a link to the finished image instead of its bytes. */
export function nanoBananaImageUrl(response: JsonValue): string {
  const parsed = responseSchema.safeParse(response);
  if (parsed.success && parsed.data.state !== undefined && parsed.data.state !== "Completed") {
    throw new Error(`Image generation did not complete (${parsed.data.state})`);
  }
  const url = parsed.success ? parsed.data.result?.image : undefined;
  if (!url || !URL.canParse(url) || new URL(url).protocol !== "https:") {
    throw new Error("Image generation returned no image link");
  }
  return url;
}

export async function downloadImage(response: Response): Promise<Uint8Array> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Generated image download failed with ${response.status}`);
  }
  if (Number(response.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) {
    await response.body.cancel();
    throw new Error("Generated image is too large");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > MAX_IMAGE_BYTES) {
      await reader.cancel();
      throw new Error("Generated image is too large");
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function imageSize(value: string | undefined): keyof typeof SIZE_OUTPUT_TOKENS {
  const size = sizeSchema.safeParse(value?.trim().toUpperCase() ?? "1K");
  if (!size.success) throw new Error("Image size must be 1K, 2K or 4K");
  return size.data;
}
