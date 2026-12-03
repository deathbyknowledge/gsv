import { redactDiagnosticText } from "../../../../packages/gsv/src/diagnostics.js";
import type { AdapterDeliveryRefusal } from "../../../../packages/gsv/src/protocol/adapters.js";
import { classifyNonIdempotentProviderStatus, type DeliveryFailureKind } from "../../shared/src/delivery-ledger";
import { cancelResponseBody, responseBodyToBinaryBody } from "../../shared/src/media-body";
import type { BinaryBody } from "./types";
import { z } from "zod";

export const SENDBLUE_API_BASE = "https://api.sendblue.com/api";
/** Sendblue takes at most this many characters in one message. */
export const SENDBLUE_TEXT_LIMIT = 18_996;
/** How long Sendblue may take to answer; a later answer is an unknown outcome. */
const REQUEST_TIMEOUT_MS = 15_000;
/** Uploading a large file takes longer than a message. */
const UPLOAD_TIMEOUT_MS = 60_000;
const MAX_RESPONSE_BYTES = 8 * 1024;
/** Sendblue's error codes for a rule that held a message back, which `declined` reads. */
const DECLINE_CODES = new Set([429, 4001, 4002, 5003, 5509]);
/** The longest typing indicator Sendblue shows before it ends on its own. */
const TYPING_MAX_MS = 300_000;

export type SendblueFetch = (input: string, init?: RequestInit) => Promise<Response>;
export type SendblueCredentials = { keyId: string; secretKey: string; fromNumber: string };
export type SendblueMessage = { content?: string; mediaUrl?: string; replyTo?: string };
export type SendblueAccepted = { messageHandle?: string; status: string };

const messageResponseSchema = z.object({
  status: z.string().optional(),
  message_handle: z.string().max(128).optional().nullable(),
  error_code: z.union([z.number(), z.string()]).optional().nullable(),
  error_key: z.string().max(128).optional().nullable(),
  error_message: z.string().optional().nullable(),
}).passthrough();
const uploadResponseSchema = z.object({ media_url: z.string().url() }).passthrough();
const errorSchema = z.object({
  status: z.union([z.string(), z.number()]).optional(),
  message: z.string().optional(),
  error_message: z.string().optional().nullable(),
  error_code: z.union([z.number(), z.string()]).optional().nullable(),
  error_key: z.string().max(128).optional().nullable(),
}).passthrough();

export class SendblueApiError extends Error {
  constructor(
    message: string,
    readonly kind: DeliveryFailureKind,
    readonly status?: number,
    readonly reason?: AdapterDeliveryRefusal,
    /** Sendblue's stable name for the rule that declined a message, such as `OPTED_OUT`. */
    readonly errorKey?: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SendblueApiError";
  }
}

/**
 * Sends one message. Sendblue documents an `Idempotency-Key` header without saying how long or how
 * it holds, so a send whose answer is lost stays an unknown outcome and is never repeated.
 */
export async function sendSendblueMessage(
  credentials: SendblueCredentials,
  number: string,
  message: SendblueMessage,
  idempotencyKey: string,
  fetcher: SendblueFetch,
): Promise<SendblueAccepted> {
  const payload = {
    number,
    from_number: credentials.fromNumber,
    ...(message.content ? { content: message.content } : undefined),
    ...(message.mediaUrl ? { media_url: message.mediaUrl } : undefined),
    ...(message.replyTo ? { reply_to: { message_handle: message.replyTo } } : undefined),
  };
  const { response, text } = await call(credentials, "send-message", payload, fetcher, { "Idempotency-Key": idempotencyKey });
  if (!response.ok) throw apiError("send-message", response, text);
  const parsed = parseJson(text, messageResponseSchema);
  if (!parsed?.status) throw new SendblueApiError("Sendblue accepted a message without saying what happened to it", "ambiguous", response.status);
  const status = parsed.status.toUpperCase();
  if (status === "ERROR" || status === "DECLINED") throw declined("send-message", response, parsed);
  return { status, ...(parsed.message_handle ? { messageHandle: parsed.message_handle } : undefined) };
}

/** Hosts a file on Sendblue's CDN for `media_url`, which must end with the file's extension. */
export async function uploadSendblueFile(
  credentials: SendblueCredentials,
  file: { bytes: Uint8Array; filename: string; mimeType: string },
  fetcher: SendblueFetch,
): Promise<string> {
  const form = new FormData();
  form.set("file", new File([file.bytes], file.filename, { type: file.mimeType }));
  let response: Response;
  let text: string;
  try {
    response = await fetcher(`${SENDBLUE_API_BASE}/upload-file`, {
      method: "POST",
      headers: authorization(credentials),
      body: form,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    text = await boundedText(response);
  } catch (error) {
    if (error instanceof SendblueApiError) throw error;
    // An upload sends no one anything, so trying it again is safe.
    throw new SendblueApiError("Sendblue upload got no answer", "retryable", undefined, undefined, undefined, { cause: error });
  }
  if (!response.ok) {
    const error = apiError("upload-file", response, text);
    throw error.kind === "ambiguous" ? new SendblueApiError(error.message, "retryable", error.status) : error;
  }
  const parsed = parseJson(text, uploadResponseSchema);
  if (!parsed || !parsed.media_url.startsWith("https://")) throw new SendblueApiError("Sendblue upload returned no address", "retryable", response.status);
  return parsed.media_url;
}

/** Shows or ends the typing dots in a one-to-one iMessage chat. Best effort: Sendblue may answer SENT and show nothing. */
export async function sendSendblueTyping(
  credentials: SendblueCredentials,
  number: string,
  state: "start" | "stop",
  fetcher: SendblueFetch,
): Promise<void> {
  const payload = { number, from_number: credentials.fromNumber, state, ...(state === "start" ? { max_duration_ms: TYPING_MAX_MS } : undefined) };
  const { response, text } = await call(credentials, "send-typing-indicator", payload, fetcher);
  if (!response.ok) throw apiError("send-typing-indicator", response, text);
}

/** Adds a tapback to a message the person sent, or takes it off with a leading `-`. */
export async function sendSendblueReaction(
  credentials: SendblueCredentials,
  messageHandle: string,
  reaction: string,
  fetcher: SendblueFetch,
): Promise<void> {
  const { response, text } = await call(credentials, "send-reaction", { from_number: credentials.fromNumber, message_handle: messageHandle, reaction }, fetcher);
  if (!response.ok) throw apiError("send-reaction", response, text);
}

/** Marks the person's messages read, where the person shares read receipts. */
export async function markSendblueRead(credentials: SendblueCredentials, number: string, fetcher: SendblueFetch): Promise<void> {
  const { response, text } = await call(credentials, "mark-read", { number, from_number: credentials.fromNumber }, fetcher);
  if (!response.ok) throw apiError("mark-read", response, text);
}

/**
 * Streams the file of a message the person sent, from the CDN address Sendblue gave. A file that is
 * gone or refused fails for good; anything else is worth another try.
 */
export async function downloadSendblueMedia(
  url: string,
  maxBytes: number,
  fetcher: SendblueFetch,
): Promise<{ body: BinaryBody & { length: number }; mimeType?: string }> {
  if (!url.startsWith("https://")) throw new SendblueApiError("Sendblue media address is not HTTPS", "permanent");
  let response: Response;
  try {
    response = await fetcher(url, { signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
  } catch (error) {
    if (error instanceof SendblueApiError) throw error;
    throw new SendblueApiError("Sendblue media download failed", "retryable", undefined, undefined, undefined, { cause: error });
  }
  if (!response.ok) {
    await cancelResponseBody(response, "Sendblue media download failed");
    const retryable = response.status === 429 || response.status === 408 || response.status >= 500;
    throw new SendblueApiError(`Sendblue media download failed (HTTP ${response.status})`, retryable ? "retryable" : "permanent", response.status);
  }
  const mimeType = response.headers.get("content-type") ?? undefined;
  try {
    const body = await responseBodyToBinaryBody(response, { maxBytes, label: "Sendblue media" });
    return mimeType === undefined ? { body } : { body, mimeType };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Sendblue media could not be read";
    throw new SendblueApiError(detail, /exceeds (?:transfer )?limit/.test(detail) ? "permanent" : "retryable", response.status, undefined, undefined, { cause: error });
  }
}

async function call(
  credentials: SendblueCredentials,
  endpoint: string,
  payload: { [field: string]: string | number | { message_handle: string } | undefined },
  fetcher: SendblueFetch,
  extraHeaders: Record<string, string> = {},
): Promise<{ response: Response; text: string }> {
  const headers = authorization(credentials);
  headers.set("Content-Type", "application/json");
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  try {
    const response = await fetcher(`${SENDBLUE_API_BASE}/${endpoint}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return { response, text: await boundedText(response) };
  } catch (error) {
    if (error instanceof SendblueApiError) throw error;
    throw new SendblueApiError(`Sendblue ${endpoint} got no answer`, "ambiguous", undefined, undefined, undefined, { cause: error });
  }
}

/**
 * Sendblue's refusals: 429 is its request rate, rejected before anything is queued; a declined
 * message is HTTP 400 with the rule in `error_key`; a 5xx may or may not have queued the message.
 */
function apiError(endpoint: string, response: Response, text: string): SendblueApiError {
  const parsed = parseJson(text, errorSchema);
  logFailure(endpoint, response.status, parsed);
  // The request rate refuses a call before anything is queued, whatever the body says.
  if (response.status === 429) return new SendblueApiError(`Sendblue refused ${endpoint} for its request rate`, "retryable", 429);
  if (parsed && (parsed.error_key || String(parsed.status ?? "").toUpperCase() === "DECLINED" || DECLINE_CODES.has(Number(parsed.error_code)))) {
    return declined(endpoint, response, parsed);
  }
  const said = parsed?.message ?? parsed?.error_message ?? "";
  const message = `Sendblue refused ${endpoint} (HTTP ${response.status})${said ? `: ${providerText(said)}` : ""}`;
  if (response.status === 401 || response.status === 403) {
    // An error reaches the operator's error tracking: every send fails until the keys are fixed.
    console.error(new Error(`Sendblue refused the API keys (HTTP ${response.status})`));
  }
  return new SendblueApiError(message, classifyNonIdempotentProviderStatus(response.status), response.status);
}

/** A message a Sendblue rule declined before sending it; nothing went out. */
function declined(endpoint: string, response: Response, parsed: z.infer<typeof errorSchema>): SendblueApiError {
  const key = parsed.error_key?.trim().toUpperCase() || String(parsed.error_code ?? "").toUpperCase();
  const code = Number(parsed.error_code);
  const message = `Sendblue declined ${endpoint}${key ? ` (${key})` : ""}`;
  if (key === "OPTED_OUT") return new SendblueApiError(message, "permanent", response.status, "recipient-opted-out", key);
  if (code === 4002) return new SendblueApiError(message, "permanent", response.status, "recipient-unreachable", key);
  if (key.startsWith("PRE_REPLY_")) return new SendblueApiError(message, "permanent", response.status, "reply-required", key);
  if (key.endsWith("LIMIT_REACHED") || code === 429) {
    // Only another plan or line lifts these before their window ends, so they reach error tracking.
    console.error(new Error(`Sendblue declined a message for a line limit: ${key || code}`));
    return new SendblueApiError(message, "permanent", response.status, "quota-exhausted", key);
  }
  // Sendblue declines a message over its sending rate without queueing it; it may go out later.
  if (code === 4001 || code === 5003 || code === 5509) return new SendblueApiError(message, "retryable", response.status, undefined, key);
  return new SendblueApiError(message, "permanent", response.status, undefined, key);
}

/** What an operator needs to tell one failure from another, and nothing of what was said. */
function logFailure(endpoint: string, status: number, parsed: z.infer<typeof errorSchema> | null): void {
  console.warn(JSON.stringify({
    component: "managed_imessage",
    event: "api_call_failed",
    endpoint,
    status,
    errorKey: parsed?.error_key?.slice(0, 64),
    errorCode: parsed?.error_code === undefined || parsed.error_code === null ? undefined : String(parsed.error_code).slice(0, 32),
    message: parsed?.message ? providerText(parsed.message) : undefined,
  }));
}

/** Sendblue's own words about a failure, which may name the person, without their number or address. */
function providerText(text: string): string {
  return redactDiagnosticText(
    text.replace(/[^\s@]+@[^\s@]+/g, "[address]").replace(/\+?\d[\d\s().-]{5,}\d/g, "[number]"),
    256,
  );
}

function parseJson<T>(text: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

async function boundedText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    length += value.byteLength;
    text += decoder.decode(value, { stream: true });
    if (length > MAX_RESPONSE_BYTES) {
      await reader.cancel("Sendblue response is long enough to read").catch(() => undefined);
      return text;
    }
  }
}

function authorization(credentials: SendblueCredentials): Headers {
  return new Headers({ "sb-api-key-id": credentials.keyId, "sb-api-secret-key": credentials.secretKey });
}
