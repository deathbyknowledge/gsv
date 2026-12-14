import { z } from "zod";
import { imessageMediaFromUrl, type IMessageInboundMediaSource } from "./imessage-inbound-media";
import { normalizeIMessageHandle } from "./managed-config";

const MAX_TEXT_LENGTH = 16_384;
/** Sendblue's handles are UUIDs; this only bounds what is kept. */
const HANDLE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** The service that carried a message: only iMessage proves who sent it. */
const IMESSAGE_SERVICE = "imessage";

const handleSchema = z.string().regex(HANDLE_PATTERN);
const sendblueEventSchema = z.object({
  is_outbound: z.boolean().optional().catch(undefined),
  status: z.string().max(32).optional().catch(undefined),
  message_handle: handleSchema.optional().catch(undefined),
  content: z.string().optional().nullable().catch(undefined),
  from_number: z.string().max(320).optional().nullable().catch(undefined),
  number: z.string().max(320).optional().nullable().catch(undefined),
  to_number: z.string().max(32).optional().nullable().catch(undefined),
  sendblue_number: z.string().max(32).optional().nullable().catch(undefined),
  service: z.string().max(32).optional().nullable().catch(undefined),
  media_url: z.string().max(2048).optional().nullable().catch(undefined),
  message_type: z.string().max(32).optional().nullable().catch(undefined),
  group_id: z.string().max(128).optional().nullable().catch(undefined),
  date_sent: z.string().max(64).optional().nullable().catch(undefined),
  is_reaction: z.boolean().optional().nullable().catch(undefined),
  app_card: z.unknown().optional(),
  reply_to: z.object({ message_handle: handleSchema }).passthrough().optional().nullable().catch(undefined),
  location: z.object({ latitude: z.number(), longitude: z.number() }).passthrough().optional().nullable().catch(undefined),
  error_code: z.union([z.number(), z.string().max(32)]).optional().nullable().catch(undefined),
  error_key: z.string().max(64).optional().nullable().catch(undefined),
}).passthrough();

/** Who a message came from. A one-to-one chat's surface is the person's own handle. */
export type IMessageEventSource = {
  actorId: string;
  surfaceId: string;
  timestamp: number;
};

export type ManagedIMessageInbound = IMessageEventSource & {
  deliveryId: string;
  messageId: string;
  text: string;
  media?: IMessageInboundMediaSource;
  replyToId?: string;
  unsupportedContent: boolean;
};

export type ManagedIMessagePeerEvent =
  | { kind: "message"; inbound: ManagedIMessageInbound }
  /** A message that came by SMS or RCS, whose sender iMessage doesn't vouch for. */
  | { kind: "sms"; source: IMessageEventSource; deliveryId: string };

export type SendblueWebhookOutcome =
  | { kind: "event"; event: ManagedIMessagePeerEvent }
  /** Sendblue reports that a message Ship sent failed after it was accepted. */
  | { kind: "delivery-failed"; errorCode?: string; errorKey?: string; service?: string }
  | { kind: "ignored"; why: "outbound" | "other-line" | "group" | "reaction" | "unknown" }
  | { kind: "invalid" };

/**
 * What one webhook delivery means for the line `line`. Sendblue's webhooks belong to the account, so
 * messages to its other lines arrive here too and are left alone, as are group chats while Ship
 * offers none, reactions, and outbound statuses other than failures.
 */
export function normalizeSendblueWebhook<T>(payload: T, line: string): SendblueWebhookOutcome {
  const parsed = sendblueEventSchema.safeParse(payload);
  if (!parsed.success) return { kind: "invalid" };
  const event = parsed.data;
  if (event.is_outbound === true) {
    const status = event.status?.toUpperCase();
    if (status !== "ERROR" && status !== "DECLINED") return { kind: "ignored", why: "outbound" };
    return {
      kind: "delivery-failed",
      ...(event.error_code === undefined || event.error_code === null ? undefined : { errorCode: String(event.error_code) }),
      ...(event.error_key ? { errorKey: event.error_key } : undefined),
      ...(event.service ? { service: event.service } : undefined),
    };
  }
  if (event.is_outbound !== false || !event.message_handle) return { kind: "ignored", why: "unknown" };
  if ((event.sendblue_number ?? event.to_number)?.trim() !== line) return { kind: "ignored", why: "other-line" };
  if (event.message_type === "group" || event.group_id) return { kind: "ignored", why: "group" };
  if (event.is_reaction) return { kind: "ignored", why: "reaction" };
  const actorId = normalizeIMessageHandle(event.from_number ?? event.number);
  if (!actorId) return { kind: "invalid" };
  const sentAt = Date.parse(event.date_sent ?? "");
  const source: IMessageEventSource = { actorId, surfaceId: actorId, timestamp: Number.isFinite(sentAt) ? sentAt : Date.now() };
  const deliveryId = event.message_handle;
  if (event.service?.trim().toLowerCase() !== IMESSAGE_SERVICE) return { kind: "event", event: { kind: "sms", source, deliveryId } };

  // iMessage marks where an attachment sat in the text with U+FFFC; the attachment comes as media.
  const words = event.content?.replace(/\r\n?/g, "\n").replace(/\uFFFC/g, "").trim().slice(0, MAX_TEXT_LENGTH) ?? "";
  const media = event.media_url?.trim() ? imessageMediaFromUrl(event.media_url.trim(), deliveryId) : null;
  const location = event.location ? locationText(event.location) : null;
  const text = words || location || media?.label || "";
  const inbound: ManagedIMessageInbound = {
    ...source,
    deliveryId,
    messageId: deliveryId,
    text,
    unsupportedContent: !text || (event.app_card !== undefined && event.app_card !== null),
  };
  if (media) inbound.media = media.source;
  if (event.reply_to?.message_handle) inbound.replyToId = event.reply_to.message_handle;
  return { kind: "event", event: { kind: "message", inbound } };
}

/** Compares the secret Sendblue sends in `sb-signing-secret` with the configured one, in constant time. */
export async function verifySendblueSecret(presented: string | null, secret: string): Promise<boolean> {
  if (!presented) return false;
  // Digests of equal length make the comparison independent of where the two values first differ.
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(presented)),
    crypto.subtle.digest("SHA-256", encoder.encode(secret)),
  ]).then((digests) => digests.map((digest) => new Uint8Array(digest)));
  let difference = 0;
  for (let index = 0; index < left!.length; index += 1) difference |= left![index]! ^ right![index]!;
  return difference === 0;
}

function locationText(location: { latitude: number; longitude: number }): string | null {
  const { latitude, longitude } = location;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return `Location: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
}

/** Asks the platform where this account is connected, or how to connect it. */
export function isManagedIMessagePairCommand(text: string): boolean {
  const command = text.trim().split(/\s+/, 1)[0]?.toLowerCase();
  return command === "/start" || command === "/connect" || command === "/link";
}
