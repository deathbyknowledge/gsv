import {
  normalizeTranscriptionResponse,
  transcribeAudioWithWorkersAi,
  type AudioTranscriptionBinding,
  type AudioTranscriptionRequest,
  type AudioTranscriptionResult,
} from "./transcription";
import {
  DEFAULT_AUDIO_SPEECH_ENCODING,
  DEFAULT_AUDIO_SPEECH_TIMEOUT_MS,
  synthesizeSpeechWithWorkersAi,
  type AudioSpeechBinding,
  type AudioSpeechRequest,
  type AudioSpeechResult,
} from "./speech";
import {
  binaryDataFromBase64,
  binaryDataFromBytes,
  decodeBase64Bytes,
  normalizeBase64Data,
} from "./base64";
import { raceWithAbort } from "../shared/abort";
import { TimeoutError, withTimeout } from "../shared/timeout";
import { sniffImageMimeType } from "./image-mime";
import { downloadImage, NANO_BANANA_IMAGE_MODEL, nanoBananaImageUrl, nanoBananaInput, nanoBananaOutputTokens } from "./nano-banana";
import { jsonObjectSchema, jsonValueSchema, type JsonObject, type JsonValue } from "@humansandmachines/gsv/protocol";
import * as z from "zod/mini";

export type CapabilityFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type AiCapabilityRuntime<Binding = AudioTranscriptionBinding & AudioSpeechBinding & ImageGenerationBinding> = {
  workersAi?: Binding;
  fetch?: CapabilityFetch;
};

export type ImageGenerationBinding = {
  run(model: string, input: JsonObject, options?: { gateway: { id: string; collectLog: boolean } }): Promise<ImageGenerationResponse>;
};

type ImageGenerationResponse =
  | Response
  | ReadableStream<Uint8Array>
  | ArrayBuffer
  | ArrayBufferView
  | Blob
  | JsonValue;

export type ImageGenerationRequest = {
  provider: string;
  apiKey?: string;
  model: string;
  prompt: string;
  size?: string;
  aspect?: string;
  quality?: string;
  format?: string;
  timeoutMs?: number;
};

export type ImageGenerationResult = {
  bytes?: Uint8Array;
  mimeType: string;
  provider: string;
  model: string;
  revisedPrompt?: string;
  url?: string;
};

export const OPENAI_PROVIDER = "openai";
export const DEFAULT_IMAGE_GENERATION_MODEL = "@cf/black-forest-labs/flux-1-schnell";
export const DEFAULT_IMAGE_GENERATION_TIMEOUT_MS = 110_000;

const OPENAI_API_BASE = "https://api.openai.com/v1";

export async function transcribeAudio(
  runtime: AiCapabilityRuntime<AudioTranscriptionBinding>,
  request: AudioTranscriptionRequest,
): Promise<AudioTranscriptionResult | null> {
  if (request.signal?.aborted) {
    throw request.signal.reason ?? new Error("Transcription cancelled");
  }
  const provider = normalizeProvider(request.provider);
  const timeoutMs = normalizePositiveNumber(request.timeoutMs);
  if (isWorkersAiProvider(provider)) {
    return transcribeAudioWithWorkersAi(runtime.workersAi, {
      ...request,
      model: requireConfiguredValue(request.model, "Audio transcription model"),
      timeoutMs,
    });
  }
  if (isOpenAiProvider(provider)) {
    return transcribeAudioWithOpenAi(getFetch(runtime.fetch), {
      ...request,
      provider,
      model: requireConfiguredValue(request.model, "Audio transcription model"),
      timeoutMs,
    });
  }
  throw new Error(`Unsupported audio transcription provider: ${provider}`);
}

export async function synthesizeSpeech(
  runtime: AiCapabilityRuntime<AudioSpeechBinding>,
  request: AudioSpeechRequest & { provider?: string; apiKey?: string },
): Promise<AudioSpeechResult | null> {
  const provider = normalizeProvider(request.provider);
  if (isWorkersAiProvider(provider)) {
    return synthesizeSpeechWithWorkersAi(runtime.workersAi, {
      ...request,
      model: requireConfiguredValue(request.model, "Speech synthesis model"),
    });
  }
  if (isOpenAiProvider(provider)) {
    return synthesizeSpeechWithOpenAi(getFetch(runtime.fetch), {
      ...request,
      provider,
      model: requireConfiguredValue(request.model, "Speech synthesis model"),
      voice: requireConfiguredValue(request.voice, "OpenAI speech voice"),
    });
  }
  throw new Error(`Unsupported speech provider: ${provider}`);
}

export async function generateImage(
  runtime: AiCapabilityRuntime<ImageGenerationBinding>,
  request: ImageGenerationRequest,
): Promise<ImageGenerationResult | null> {
  const provider = normalizeProvider(request.provider);
  if (isWorkersAiProvider(provider)) {
    return request.model === NANO_BANANA_IMAGE_MODEL
      ? await generateImageWithNanoBanana(runtime, request)
      : await generateImageWithWorkersAi(runtime.workersAi, request);
  }
  if (isOpenAiProvider(provider)) {
    return await generateImageWithOpenAi(getFetch(runtime.fetch), {
      ...request,
      provider,
      model: requireConfiguredValue(request.model, "Image generation model"),
    });
  }
  throw new Error(`Unsupported image generation provider: ${provider}`);
}

async function transcribeAudioWithOpenAi(
  fetchFn: CapabilityFetch,
  request: AudioTranscriptionRequest & { provider: string; model: string },
): Promise<AudioTranscriptionResult | null> {
  const apiKey = requireApiKey(request.apiKey, "OpenAI audio transcription");
  const base64 = normalizeBase64Data(request.data);
  if (!base64) {
    return null;
  }

  const form = new FormData();
  const bytes = decodeBase64Bytes(base64);
  // SAFETY: The sliced ArrayBuffer covers exactly the decoded byte range.
  const audioBuffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  form.append(
    "file",
    new Blob([audioBuffer], {
      type: normalizeAudioMimeType(request.mimeType),
    }),
    normalizeOptionalText(request.filename) || defaultAudioFilename(request.mimeType),
  );
  form.append("model", request.model);
  form.append("response_format", "json");
  if (request.mode !== "translate" && normalizeOptionalText(request.language)) {
    form.append("language", normalizeOptionalText(request.language)!);
  }
  if (normalizeOptionalText(request.prompt)) {
    form.append("prompt", normalizeOptionalText(request.prompt)!);
  }

  const endpoint = request.mode === "translate"
    ? `${OPENAI_API_BASE}/audio/translations`
    : `${OPENAI_API_BASE}/audio/transcriptions`;
  const body = await withFetchTimeout(
    fetchFn,
    endpoint,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
    },
    request.timeoutMs,
    "OpenAI audio transcription",
    async (response) => {
      await throwIfNotOk(response, "OpenAI audio transcription");
      return parseResponseBody(response);
    },
    request.signal,
  );
  const normalized = normalizeOpenAiTranscriptionResponse(body);
  return normalized ? { ...normalized, provider: OPENAI_PROVIDER, model: request.model } : null;
}

async function synthesizeSpeechWithOpenAi(
  fetchFn: CapabilityFetch,
  request: AudioSpeechRequest & { provider: string; apiKey?: string },
): Promise<AudioSpeechResult | null> {
  const apiKey = requireApiKey(request.apiKey, "OpenAI speech synthesis");
  const model = requireConfiguredValue(request.model, "OpenAI speech synthesis model");
  const voice = requireConfiguredValue(request.voice, "OpenAI speech voice");
  const format = normalizeOpenAiSpeechFormat(request.encoding, request.container);
  const timeoutMs = normalizePositiveNumber(request.timeoutMs) ?? DEFAULT_AUDIO_SPEECH_TIMEOUT_MS;
  const body: JsonObject = {
    model,
    input: request.text,
    voice,
    response_format: format,
  };
  if (normalizeOptionalText(request.language)) {
    body.instructions = `Speak in ${normalizeOptionalText(request.language)}.`;
  }

  const audio = await withFetchTimeout(
    fetchFn,
    `${OPENAI_API_BASE}/audio/speech`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
    "OpenAI speech synthesis",
    async (response) => {
      await throwIfNotOk(response, "OpenAI speech synthesis");
      return binaryDataFromBytes(
        await response.arrayBuffer(),
        response.headers.get("content-type") || mimeTypeForOpenAiSpeechFormat(format),
      );
    },
  );
  return audio
    ? {
      ...audio,
      provider: OPENAI_PROVIDER,
      model,
      voice,
      encoding: format,
    }
    : null;
}

/** What an operator-paid image counts for; models billed another way count for nothing. */
export function imageOutputTokens(model: string, size: string | undefined): number {
  return model === NANO_BANANA_IMAGE_MODEL ? nanoBananaOutputTokens(size) : 0;
}

async function generateImageWithNanoBanana(
  runtime: AiCapabilityRuntime<ImageGenerationBinding>,
  request: ImageGenerationRequest,
): Promise<ImageGenerationResult | null> {
  const ai = runtime.workersAi;
  const prompt = normalizeOptionalText(request.prompt);
  if (!ai || !prompt) return null;
  const input = nanoBananaInput({
    prompt,
    size: normalizeOptionalText(request.size),
    aspect: normalizeOptionalText(request.aspect),
    format: normalizeImageOutputFormat(request.format),
  });
  const fetchFn = getFetch(runtime.fetch);
  const timeoutMs = normalizePositiveNumber(request.timeoutMs) ?? DEFAULT_IMAGE_GENERATION_TIMEOUT_MS;
  const bytes = await withTimeout((async () => {
    // The gateway logs prompts and responses unless each request says not to.
    const response = jsonValueSchema.safeParse(
      await ai.run(NANO_BANANA_IMAGE_MODEL, input, { gateway: { id: "default", collectLog: false } }),
    );
    if (!response.success) throw new Error("Image generation returned an invalid response");
    return downloadImage(await fetchFn(nanoBananaImageUrl(response.data)));
  })(), timeoutMs, `Image generation timed out after ${timeoutMs}ms`);
  const mimeType = sniffImageMimeType(bytes);
  if (!mimeType) throw new Error("Generated file is not an image");
  return { bytes, mimeType, provider: "workers-ai", model: NANO_BANANA_IMAGE_MODEL };
}

async function generateImageWithWorkersAi(
  ai: ImageGenerationBinding | undefined,
  request: ImageGenerationRequest,
): Promise<ImageGenerationResult | null> {
  if (!ai) {
    return null;
  }
  const model = requireConfiguredValue(request.model, "Workers AI image generation model");
  const prompt = normalizeOptionalText(request.prompt);
  if (!prompt) {
    return null;
  }
  requireNoAspect(request, model);
  const requestedFormat = normalizeImageOutputFormat(request.format);
  if (model === DEFAULT_IMAGE_GENERATION_MODEL && requestedFormat && requestedFormat !== "jpeg") {
    throw new Error(
      `${DEFAULT_IMAGE_GENERATION_MODEL} returns JPEG and does not support ${requestedFormat} output`,
    );
  }
  const timeoutMs = normalizePositiveNumber(request.timeoutMs) ?? DEFAULT_IMAGE_GENERATION_TIMEOUT_MS;
  const response = await withTimeout(
    ai.run(model, { prompt }),
    timeoutMs,
    `Image generation timed out after ${timeoutMs}ms`,
  );
  const image = await normalizeImageGenerationResponse(
    response,
    model === DEFAULT_IMAGE_GENERATION_MODEL ? "image/jpeg" : "image/png",
  );
  return image ? { ...image, provider: "workers-ai", model } : null;
}

async function generateImageWithOpenAi(
  fetchFn: CapabilityFetch,
  request: ImageGenerationRequest & { provider: string; model: string },
): Promise<ImageGenerationResult | null> {
  const apiKey = requireApiKey(request.apiKey, "OpenAI image generation");
  const model = requireConfiguredValue(request.model, "OpenAI image generation model");
  const prompt = normalizeOptionalText(request.prompt);
  if (!prompt) {
    return null;
  }

  requireNoAspect(request, model);
  const body: JsonObject = {
    model,
    prompt,
    n: 1,
  };
  const size = normalizeOptionalText(request.size);
  if (size) body.size = size;
  const quality = normalizeOptionalText(request.quality);
  if (quality) body.quality = quality;
  const format = normalizeImageOutputFormat(request.format);
  if (format && !isDallEModel(model)) {
    body.output_format = format;
  }
  if (isDallEModel(model)) {
    body.response_format = "b64_json";
  }

  const timeoutMs = normalizePositiveNumber(request.timeoutMs) ?? DEFAULT_IMAGE_GENERATION_TIMEOUT_MS;
  const payload = await withFetchTimeout(
    fetchFn,
    `${OPENAI_API_BASE}/images/generations`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
    "OpenAI image generation",
    async (response) => {
      await throwIfNotOk(response, "OpenAI image generation");
      return parseResponseBody(response);
    },
  );
  const image = await normalizeImageGenerationResponse(payload, mimeTypeForImageFormat(format));
  return image ? { ...image, provider: OPENAI_PROVIDER, model } : null;
}

function normalizeOpenAiTranscriptionResponse(value: JsonValue): Omit<AudioTranscriptionResult, "provider" | "model"> | null {
  const stringValue = normalizeOptionalText(value);
  if (stringValue) {
    const text = stringValue;
    return text ? { text } : null;
  }
  const parsed = jsonObjectSchema.safeParse(value);
  if (!parsed.success) return null;
  const record = parsed.data;
  const text = normalizeOptionalText(record.text) ?? "";
  if (!text) {
    return null;
  }
  const providerResult = normalizeTranscriptionResponse(record);
  const duration = normalizePositiveNumber(record.duration) ?? providerResult?.duration;
  const language = normalizeOptionalText(record.language) ?? providerResult?.language;
  const segments = Array.isArray(record.segments) ? record.segments : providerResult?.segments;
  const result: Omit<AudioTranscriptionResult, "provider" | "model"> = { text };
  if (duration !== undefined) result.duration = duration;
  if (language) result.language = language;
  if (segments) result.segments = segments;
  return result;
}

async function normalizeImageGenerationResponse(
  response: ImageGenerationResponse,
  fallbackMimeType: string,
): Promise<Omit<ImageGenerationResult, "provider" | "model"> | null> {
  if (response instanceof Response) {
    return imageDataFromBytes(
      await response.arrayBuffer(),
      fallbackMimeType,
      response.headers.get("content-type"),
    );
  }
  if (response instanceof ReadableStream) {
    return imageDataFromBytes(await new Response(response).arrayBuffer(), fallbackMimeType);
  }
  if (response instanceof ArrayBuffer) {
    return imageDataFromBytes(response, fallbackMimeType);
  }
  if (ArrayBuffer.isView(response)) {
    return imageDataFromBytes(response, fallbackMimeType);
  }
  if (response instanceof Blob) {
    return imageDataFromBytes(await response.arrayBuffer(), fallbackMimeType, response.type);
  }
  const responseText = z.string().safeParse(response);
  if (responseText.success && responseText.data.trim().length > 0) {
    return imageDataFromBase64(responseText.data.trim(), fallbackMimeType);
  }
  const parsed = jsonObjectSchema.safeParse(response);
  if (!parsed.success) return null;
  const record = parsed.data;
  if (Array.isArray(record.data) && record.data.length > 0) {
    for (const item of record.data) {
      const image = await normalizeImageGenerationResponse(item, fallbackMimeType);
      if (image) {
        const itemRecord = jsonObjectSchema.safeParse(item);
        const revisedPrompt = itemRecord.success
          ? firstString(itemRecord.data.revised_prompt)
          : undefined;
        return revisedPrompt ? { ...image, revisedPrompt } : image;
      }
    }
  }

  const base64 = firstString(record.b64_json, record.image, record.data, record.output, record.result);
  if (base64) {
    const image = imageDataFromBase64(
      base64,
      fallbackMimeType,
      firstString(record.mimeType, record.mime_type, record.contentType, record.content_type),
    );
    if (!image) {
      return null;
    }
    const revisedPrompt = firstString(record.revised_prompt);
    return revisedPrompt ? { ...image, revisedPrompt } : image;
  }

  const url = firstString(record.url);
  if (url) {
    const revisedPrompt = firstString(record.revised_prompt);
    return revisedPrompt
      ? { mimeType: "", url, revisedPrompt }
      : { mimeType: "", url };
  }

  return null;
}

function imageDataFromBytes(
  value: ArrayBuffer | ArrayBufferView,
  fallbackMimeType: string,
  explicitMimeType?: string | null,
): { bytes: Uint8Array; mimeType: string } | null {
  return resolveImageData(binaryDataFromBytes(value, fallbackMimeType), fallbackMimeType, explicitMimeType);
}

function imageDataFromBase64(
  value: string,
  fallbackMimeType: string,
  explicitMimeType?: string,
): { bytes: Uint8Array; mimeType: string } | null {
  const image = binaryDataFromBase64(value, fallbackMimeType);
  const dataUrlMimeType = /^data:[^;,]+;base64,/i.test(value) ? image?.mimeType : undefined;
  return resolveImageData(image, fallbackMimeType, dataUrlMimeType ?? explicitMimeType);
}

function resolveImageData(
  image: { bytes: Uint8Array; mimeType: string } | null,
  fallbackMimeType: string,
  explicitMimeType?: string | null,
): { bytes: Uint8Array; mimeType: string } | null {
  if (!image) return null;
  return {
    ...image,
    mimeType: normalizeImageMimeType(explicitMimeType)
      ?? sniffImageMimeType(image.bytes)
      ?? fallbackMimeType,
  };
}

function normalizeImageMimeType(value: JsonValue | undefined): string | undefined {
  const normalized = normalizeOptionalText(value)
    ?.split(";", 1)[0]
    .trim()
    .toLowerCase();
  return normalized?.startsWith("image/") ? normalized : undefined;
}

async function withFetchTimeout<T>(
  fetchFn: CapabilityFetch,
  url: string,
  init: RequestInit,
  timeoutMs: number | undefined,
  label: string,
  consume: (response: Response) => Promise<T>,
  callerSignal?: AbortSignal,
): Promise<T> {
  const resolvedTimeoutMs = normalizePositiveNumber(timeoutMs) ?? DEFAULT_IMAGE_GENERATION_TIMEOUT_MS;
  const timeoutController = new AbortController();
  const timeout = setTimeout(() => {
    timeoutController.abort(new TimeoutError(`${label} timed out after ${resolvedTimeoutMs}ms`));
  }, resolvedTimeoutMs);
  const signals = [timeoutController.signal];
  if (callerSignal) signals.unshift(callerSignal);
  if (init.signal) signals.unshift(init.signal);
  const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  try {
    return await raceWithAbort(
      fetchFn(url, { ...init, signal }).then(consume),
      signal,
    );
  } finally {
    clearTimeout(timeout);
  }
}

async function throwIfNotOk(response: Response, label: string): Promise<void> {
  if (response.ok) {
    return;
  }
  const text = await response.text().catch(() => "");
  const detail = text.trim() ? `: ${text.slice(0, 500)}` : "";
  throw new Error(`${label} failed with ${response.status}${detail}`);
}

async function parseResponseBody(response: Response): Promise<JsonValue> {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const value = await response.json();
    const parsed = jsonValueSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    throw new Error("Provider returned invalid JSON");
  }
  const text = await response.text();
  try {
    const parsed = jsonValueSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : text;
  } catch {
    return text;
  }
}

function getFetch(fetchFn: CapabilityFetch | undefined): CapabilityFetch {
  if (fetchFn) {
    return fetchFn;
  }
  return fetch;
}

function requireApiKey(value: string | undefined, label: string): string {
  const apiKey = normalizeOptionalText(value);
  if (!apiKey) {
    throw new Error(`${label} requires an API key`);
  }
  return apiKey;
}

function requireNoAspect(request: ImageGenerationRequest, model: string): void {
  if (normalizeOptionalText(request.aspect)) throw new Error(`${model} does not support an aspect`);
}

function normalizeProvider(value: string | undefined): string {
  const provider = normalizeOptionalText(value)?.toLowerCase();
  if (!provider) {
    throw new Error("AI provider is required");
  }
  return provider;
}

function requireConfiguredValue(value: string | undefined, label: string): string {
  const configuredValue = normalizeOptionalText(value);
  if (!configuredValue) {
    throw new Error(`${label} configuration is required`);
  }
  return configuredValue;
}

function isOpenAiProvider(provider: string): boolean {
  return provider === OPENAI_PROVIDER;
}

function normalizeOpenAiSpeechFormat(encoding: JsonValue | undefined, container: JsonValue | undefined): string {
  const normalizedEncoding = normalizeOptionalText(encoding)?.toLowerCase();
  const normalizedContainer = normalizeOptionalText(container)?.toLowerCase();
  if (normalizedContainer === "wav" || normalizedEncoding === "wav") return "wav";
  if (normalizedEncoding === "linear16" || normalizedEncoding === "pcm") return "pcm";
  if (normalizedEncoding === "opus") return "opus";
  if (normalizedEncoding === "aac") return "aac";
  if (normalizedEncoding === "flac") return "flac";
  if (normalizedEncoding === "mp3") return "mp3";
  return DEFAULT_AUDIO_SPEECH_ENCODING;
}

function mimeTypeForOpenAiSpeechFormat(format: string): string {
  switch (format) {
    case "opus":
      return "audio/opus";
    case "aac":
      return "audio/aac";
    case "flac":
      return "audio/flac";
    case "wav":
      return "audio/wav";
    case "pcm":
      return "audio/L16";
    default:
      return "audio/mpeg";
  }
}

function normalizeImageOutputFormat(value: JsonValue | undefined): string | undefined {
  const normalized = normalizeOptionalText(value)?.toLowerCase();
  if (normalized === "png" || normalized === "jpeg" || normalized === "webp") {
    return normalized;
  }
  return undefined;
}

function mimeTypeForImageFormat(format: string | undefined): string {
  if (format === "jpeg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  return "image/png";
}

function isDallEModel(model: string): boolean {
  return model.toLowerCase().startsWith("dall-e-");
}

function normalizeAudioMimeType(value: JsonValue | undefined): string {
  const normalized = normalizeOptionalText(value);
  return normalized && normalized.startsWith("audio/") ? normalized : "audio/webm";
}

function defaultAudioFilename(mimeType: string | undefined): string {
  const normalized = normalizeAudioMimeType(mimeType);
  if (normalized.includes("mpeg")) return "audio.mp3";
  if (normalized.includes("ogg")) return "audio.ogg";
  if (normalized.includes("wav")) return "audio.wav";
  if (normalized.includes("mp4")) return "audio.m4a";
  return "audio.webm";
}

function normalizePositiveNumber(value: JsonValue | undefined): number | undefined {
  const parsed = z.number().safeParse(value);
  return parsed.success && Number.isFinite(parsed.data) && parsed.data > 0 ? parsed.data : undefined;
}

function normalizeOptionalText(value: JsonValue | undefined): string | undefined {
  const parsed = z.string().safeParse(value);
  return parsed.success && parsed.data.trim().length > 0 ? parsed.data.trim() : undefined;
}

function firstString(...values: JsonValue[]): string | undefined {
  for (const value of values) {
    const text = normalizeOptionalText(value);
    if (text) return text;
  }
  return undefined;
}

function isWorkersAiProvider(provider: string): boolean {
  return provider === "workers-ai" || provider === "workersai";
}
