import { exceptionDiagnosticsSchema, type ExceptionDiagnostics } from "../diagnostics.js";
import type { BinaryBody } from "./body";
import {
  bodyFrameSchemas,
  type FrameEnvelope,
  type RequestEnvelope,
  type ResponseEnvelope,
  type SignalEnvelope,
} from "./frame";
import type { JsonPrimitive, JsonValue } from "./json";
import { jsonPrimitiveSchema } from "./json";
import { messageChoicesSchema } from "./message-choices";
import { procHilRequestSchema, type ProcHilRequest } from "./syscalls/proc";
import * as z from "zod/mini";

const ADAPTER_INSTALLATION_ID_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9._:-]{0,126}[A-Za-z0-9])?$/;
const nonEmptyStringSchema = z.string().check(z.minLength(1));
const trimmedNonEmptyStringSchema = nonEmptyStringSchema.check(
  z.refine((value) => value === value.trim()),
);
export const adapterMetadataSchema = z.record(
  z.string(),
  jsonPrimitiveSchema,
);
export const adapterConnectConfigSchema = adapterMetadataSchema;
export const adapterInstallationContextSchema = z.strictObject({
  installationId: z.string().check(z.regex(ADAPTER_INSTALLATION_ID_PATTERN)),
});

export type AdapterInstallationContext = z.infer<typeof adapterInstallationContextSchema>;
export type AdapterMetadata = Record<string, JsonPrimitive>;
export type AdapterConnectConfig = Record<string, JsonPrimitive>;

export function isAdapterInstallationContext(
  value: JsonValue,
): value is AdapterInstallationContext {
  return adapterInstallationContextSchema.safeParse(value).success;
}

export type AdapterSurfaceKind = "dm" | "group" | "channel" | "thread";

export const adapterSurfaceKindSchema = z.enum(["dm", "group", "channel", "thread"]);
export const adapterSurfaceSchema = z.strictObject({
  kind: adapterSurfaceKindSchema,
  id: z.string(),
  name: z.optional(z.string()),
  handle: z.optional(z.string()),
  threadId: z.optional(z.string()),
});

export type AdapterSurface = {
  kind: AdapterSurfaceKind;
  id: string;
  name?: string;
  handle?: string;
  threadId?: string;
};

export type AdapterActor = {
  id: string;
  name?: string;
  handle?: string;
};

export const adapterActorSchema = z.strictObject({
  id: z.string(),
  name: z.optional(z.string()),
  handle: z.optional(z.string()),
});

export type AdapterMediaBody = {
  /** Byte offset in the request's single top-level binary body. */
  offset: number;
  /** Exact byte length of this media item in the top-level body. */
  length: number;
};

export const adapterMediaBodySchema = z.strictObject({
  offset: z.number(),
  length: z.number(),
});

export type AdapterMediaType = "image" | "audio" | "video" | "document";

export type AdapterMedia = {
  type: AdapterMediaType;
  mimeType: string;
  body?: AdapterMediaBody;
  url?: string;
  filename?: string;
  size?: number;
  duration?: number;
  transcription?: string;
};

export const adapterMediaSchema = z.strictObject({
  type: z.enum(["image", "audio", "video", "document"]),
  mimeType: z.string(),
  body: z.optional(adapterMediaBodySchema),
  url: z.optional(z.string()),
  filename: z.optional(z.string()),
  size: z.optional(z.number()),
  duration: z.optional(z.number()),
  transcription: z.optional(z.string()),
});

export type AdapterInboundMessage = {
  messageId: string;
  surface: AdapterSurface;
  actor?: AdapterActor;
  text: string;
  media?: AdapterMedia[];
  /** The provider id of the message this one quotes. The Kernel resolves what it means. */
  replyToId?: string;
  timestamp?: number;
  wasMentioned?: boolean;
};

export const adapterInboundMessageSchema = z.strictObject({
  messageId: z.string(),
  surface: adapterSurfaceSchema,
  actor: z.optional(adapterActorSchema),
  text: z.string(),
  media: z.optional(z.array(adapterMediaSchema)),
  replyToId: z.optional(z.string()),
  timestamp: z.optional(z.number()),
  wasMentioned: z.optional(z.boolean()),
});

/** The longest action label every messenger shows whole; WhatsApp's link button allows 20 characters. */
export const ADAPTER_ACTION_LABEL_LIMIT = 20;

/**
 * Something a person can open from a delivered message. A messenger that has
 * link buttons shows it as one; any other shows it as a line of text, which
 * adapterActionText writes.
 */
export type AdapterSendAction = { kind: "open"; label: string; url: string };

export const adapterSendActionSchema = z.strictObject({
  kind: z.literal("open"),
  label: z.string().check(z.minLength(1), z.refine((label) => [...label].length <= ADAPTER_ACTION_LABEL_LIMIT, "Action labels are at most 20 characters")),
  url: z.string().check(z.refine((url) => URL.canParse(url) && ["https:", "http:"].includes(new URL(url).protocol), "Action URLs are http or https")),
});

/** A message's action written into its text, for a messenger that can't show it as a button. */
export function adapterActionText(text: string, action: AdapterSendAction): string {
  return `${text}\n${action.label}: ${action.url}`;
}

export type AdapterOutboundMessage = {
  /** Stable idempotency key for one logical provider delivery. */
  deliveryId: string;
  surface: AdapterSurface;
  /** Stable adapter actor identity for provider-specific reply addressing. */
  actorId?: string;
  /** Expected generation of a platform-owned peer route, when one admitted this delivery. */
  routeGeneration?: string;
  text: string;
  media?: AdapterMedia[];
  replyToId?: string;
  action?: AdapterSendAction;
  /** Replies to show as buttons; only an adapter that declares them receives this, the others get a numbered list in the text. */
  choices?: string[];
};

export const adapterOutboundMessageSchema = z.strictObject({
  deliveryId: z.string(),
  surface: adapterSurfaceSchema,
  actorId: z.optional(z.string()),
  routeGeneration: z.optional(z.string()),
  text: z.string(),
  media: z.optional(z.array(adapterMediaSchema)),
  replyToId: z.optional(z.string()),
  action: z.optional(adapterSendActionSchema),
  choices: z.optional(messageChoicesSchema),
});

/**
 * Kernel-owned route metadata carried beside a frame delivered to an adapter.
 * The adapter id and installation id remain deployment-owned service-binding
 * context and are deliberately absent from this record.
 */
export type AdapterDeliveryContext = {
  /** Stable identity for one logical provider delivery. */
  deliveryId: string;
  accountId: string;
  actorId?: string;
  surface: AdapterSurface;
  routeGeneration?: string;
  processId?: string;
  runId?: string;
  /** Semantic process projection that adapters may present in their own style. */
  processMode?: "ship" | "work";
  shipDisplaced?: boolean;
  /** Exact structured approval being presented by this send, when applicable. */
  hil?: ProcHilRequest;
};

export const adapterDeliveryContextSchema = z.strictObject({
  deliveryId: nonEmptyStringSchema,
  accountId: trimmedNonEmptyStringSchema,
  actorId: z.optional(nonEmptyStringSchema),
  surface: adapterSurfaceSchema,
  routeGeneration: z.optional(nonEmptyStringSchema),
  processId: z.optional(nonEmptyStringSchema),
  runId: z.optional(nonEmptyStringSchema),
  processMode: z.optional(z.enum(["ship", "work"])),
  shipDisplaced: z.optional(z.boolean()),
  hil: z.optional(procHilRequestSchema),
});

/** Interaction-scoped external human identity presented by a trusted adapter. */
export type AdapterLinkedPeerContext = {
  accountId: string;
  actorId: string;
  surface: AdapterSurface;
  routeGeneration?: string;
  interactionId: string;
};

export const adapterLinkedPeerContextSchema = z.strictObject({
  accountId: trimmedNonEmptyStringSchema,
  actorId: nonEmptyStringSchema,
  surface: adapterSurfaceSchema,
  routeGeneration: z.optional(nonEmptyStringSchema),
  interactionId: nonEmptyStringSchema,
});

export type AdapterActivity =
  /** Ship is about to deliver on this surface; providers end typing when the message arrives. */
  | { kind: "typing"; active: boolean; routeGeneration?: string; runId?: string }
  /**
   * Ship is working on `messageId`, the inbound message that started run `runId`. Only a run started
   * by a message from this surface sends it. `runId` lets an adapter ignore a late stop from a run a
   * newer message superseded.
   */
  | { kind: "working"; active: boolean; runId: string; messageId?: string; routeGeneration?: string }
  | { kind: "recording"; active: boolean; routeGeneration?: string }
  | { kind: "uploading"; active: boolean; routeGeneration?: string };

export const adapterActivitySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("typing"),
    active: z.boolean(),
    routeGeneration: z.optional(z.string()),
    runId: z.optional(z.string()),
  }),
  z.strictObject({
    kind: z.literal("working"),
    active: z.boolean(),
    runId: z.string(),
    messageId: z.optional(z.string()),
    routeGeneration: z.optional(z.string()),
  }),
  z.strictObject({
    kind: z.literal("recording"),
    active: z.boolean(),
    routeGeneration: z.optional(z.string()),
  }),
  z.strictObject({
    kind: z.literal("uploading"),
    active: z.boolean(),
    routeGeneration: z.optional(z.string()),
  }),
]);

export const adapterAccountStatusSchema = z.strictObject({
  accountId: trimmedNonEmptyStringSchema,
  connected: z.boolean(),
  authenticated: z.boolean(),
  mode: z.optional(z.string()),
  lastActivity: z.optional(z.number()),
  error: z.optional(z.string()),
  extra: z.optional(adapterMetadataSchema),
});

export type AdapterAccountStatus = {
  accountId: string;
  connected: boolean;
  authenticated: boolean;
  mode?: string;
  lastActivity?: number;
  error?: string;
  extra?: AdapterMetadata;
};

export const adapterInboundResultSchema = z.strictObject({
  ok: z.boolean(),
  delivered: z.optional(z.strictObject({
    uid: z.int(),
    pid: z.string(),
    runId: z.string(),
    queued: z.boolean(),
  })),
  reply: z.optional(z.strictObject({
    deliveryId: nonEmptyStringSchema,
    text: z.string(),
    replyToId: z.optional(z.string()),
  })),
  challenge: z.optional(z.strictObject({
    deliveryId: nonEmptyStringSchema,
    code: z.string(),
    prompt: z.string(),
    expiresAt: z.number(),
  })),
  replayed: z.optional(z.enum(["in_progress", "completed"])),
  droppedReason: z.optional(z.string()),
  error: z.optional(z.string()),
});

export type AdapterInboundResult = {
  ok: boolean;
  delivered?: {
    uid: number;
    pid: string;
    runId: string;
    queued: boolean;
  };
  reply?: {
    /** Stable idempotency key for delivering this immediate reply. */
    deliveryId: string;
    text: string;
    replyToId?: string;
  };
  /**
   * Kernels before 0.7.6 asked for pairing with a link challenge, and their stored
   * ingress receipts can still replay one. Adapters treat it as `pairing_required`.
   */
  challenge?: {
    deliveryId: string;
    code: string;
    prompt: string;
    expiresAt: number;
  };
  /** Set only when this provider ingress key was already claimed. */
  replayed?: "in_progress" | "completed";
  /** `pairing_required`: the Kernel has no link for a person the adapter still routes to it. */
  droppedReason?: string;
  error?: string;
};

export function isAdapterInboundResult(value: JsonValue): value is AdapterInboundResult {
  return adapterInboundResultSchema.safeParse(value).success;
}

export type AdapterConnectChallengeFormat = "raw" | "data-url";

export const adapterConnectChallengeSchema = z.strictObject({
  type: nonEmptyStringSchema,
  message: z.optional(z.string()),
  data: z.optional(z.string()),
  format: z.optional(z.enum(["raw", "data-url"])),
  expiresAt: z.optional(z.number()),
  extra: z.optional(adapterMetadataSchema),
}).check(z.refine((challenge) => challenge.type !== "qr" || Boolean(challenge.data)));

export type AdapterConnectChallenge = {
  type: string;
  message?: string;
  /**
   * Authentication payload interpreted according to `type` and `format`.
   * QR challenges use `raw` for provider QR text or `data-url` for an already
   * rendered image. Callers must not print or log this value.
   */
  data?: string;
  format?: AdapterConnectChallengeFormat;
  /** Absolute Unix time in milliseconds after which this challenge is stale. */
  expiresAt?: number;
  extra?: AdapterMetadata;
};

/** Validate an adapter authentication challenge at an RPC boundary. */
export function isAdapterConnectChallenge(value: JsonValue): value is AdapterConnectChallenge {
  return adapterConnectChallengeSchema.safeParse(value).success;
}

/** Result returned by an adapter worker's `adapterConnect` RPC method. */
export const adapterWorkerConnectResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    message: z.optional(z.string()),
    connected: z.boolean(),
    authenticated: z.boolean(),
    challenge: z.optional(adapterConnectChallengeSchema),
  }),
  z.strictObject({
    ok: z.literal(false),
    error: nonEmptyStringSchema,
    challenge: z.optional(adapterConnectChallengeSchema),
  }),
]);

export type AdapterWorkerConnectResult =
  | {
      ok: true;
      message?: string;
      connected: boolean;
      authenticated: boolean;
      challenge?: AdapterConnectChallenge;
    }
  | {
      ok: false;
      error: string;
      challenge?: AdapterConnectChallenge;
    };

/** Validate an adapter Worker's private connect RPC result before the gateway
 * turns it into the stricter public `adapter.connect` result. */
export function isAdapterWorkerConnectResult(
  value: JsonValue,
): value is AdapterWorkerConnectResult {
  return adapterWorkerConnectResultSchema.safeParse(value).success;
}

/** Result returned by an adapter worker's `adapterDisconnect` RPC method. */
export const adapterWorkerDisconnectResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    message: z.optional(z.string()),
  }),
  z.strictObject({
    ok: z.literal(false),
    error: nonEmptyStringSchema,
  }),
]);

export type AdapterWorkerDisconnectResult =
  | { ok: true; message?: string }
  | { ok: false; error: string };

/** Validate an adapter Worker's private disconnect RPC result. */
export function isAdapterWorkerDisconnectResult(
  value: JsonValue,
): value is AdapterWorkerDisconnectResult {
  return adapterWorkerDisconnectResultSchema.safeParse(value).success;
}

/** Provider delivery result normalized by an adapter's canonical frame handler. */
/**
 * Why a messenger refused a delivery outright, where the sender can act on it. The Kernel words it for the sender, so
 * provider text never has to.
 * - `reply-required`: nothing reaches the person until they write again.
 * - `attachments-need-reply`: text alone can go now; attachments only after they write again.
 * - `recipient-unreachable`: the person blocked the messenger account, or the chat is gone.
 * - `recipient-opted-out`: the person turned off messages from the account, as by sending STOP; START turns them back on.
 * - `quota-exhausted`: the operator's plan allows no more messages for now, such as for the month or the day; an answer right after the person writes may still go out.
 */
export type AdapterDeliveryRefusal = "reply-required" | "attachments-need-reply" | "recipient-unreachable" | "recipient-opted-out" | "quota-exhausted";
export const adapterDeliveryRefusalSchema = z.enum(["reply-required", "attachments-need-reply", "recipient-unreachable", "recipient-opted-out", "quota-exhausted"]);

export const adapterProviderSendResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    messageId: z.optional(z.string()),
    messageIds: z.optional(z.array(z.string())),
    deduplicated: z.optional(z.boolean()),
  }),
  z.strictObject({
    ok: z.literal(false),
    error: nonEmptyStringSchema,
    diagnostics: z.optional(exceptionDiagnosticsSchema),
    retryable: z.optional(z.boolean()),
    ambiguous: z.optional(z.boolean()),
    reason: z.optional(adapterDeliveryRefusalSchema),
  }).check(z.refine((result) => !(result.retryable === true && result.ambiguous === true)
    && (result.reason === undefined || (result.retryable !== true && result.ambiguous !== true)))),
]);

export type AdapterProviderSendResult =
  | {
      ok: true;
      /** The id that represents the delivery: its first message, or the one carrying its buttons. */
      messageId?: string;
      /** Every provider message of a delivery the messenger split, in sending order. */
      messageIds?: string[];
      deduplicated?: boolean;
    }
  | {
      ok: false;
      error: string;
      diagnostics?: ExceptionDiagnostics;
      /** True only when retrying this deliveryId may safely call the provider again. */
      retryable?: boolean;
      /** The provider may have accepted the delivery; retrying could duplicate it. */
      ambiguous?: boolean;
      /** Set only on a definite refusal the sender can act on. */
      reason?: AdapterDeliveryRefusal;
    };

/** Validate an adapter Worker's private send RPC result. */
export function isAdapterProviderSendResult(value: JsonValue): value is AdapterProviderSendResult {
  return adapterProviderSendResultSchema.safeParse(value).success;
}

export const adapterWorkerActivityResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), error: nonEmptyStringSchema }),
]);

export type AdapterWorkerActivityResult =
  | { ok: true }
  | { ok: false; error: string };

/** Validate an adapter Worker's private activity RPC result. */
export function isAdapterWorkerActivityResult(
  value: JsonValue,
): value is AdapterWorkerActivityResult {
  return adapterWorkerActivityResultSchema.safeParse(value).success;
}

export const MANAGED_TELEGRAM_ACCOUNT_ID = "managed";

export type AdapterPairingInfo = {
  accountId: string;
  configured: boolean;
  botUsername?: string;
  installUrl?: string;
  instructions?: string;
  /** Calling codes the provider keeps this account from messaging, so pairing cannot complete from there. */
  unreachableCallingCodes?: string[];
};

export type AdapterPairingRouteScope = "surface" | "actor";

export type AdapterPairingCandidate = {
  accountId: string;
  actorId: string;
  surfaceId: string;
  /**
   * Scope at which the managed peer's generation fences ingress and delivery.
   * Omitted candidates retain the original exact-surface behavior.
   */
  routeScope?: AdapterPairingRouteScope;
  actorName?: string;
  actorHandle?: string;
  expiresAt: number;
  linked: boolean;
};

export type AdapterPairingRoute = {
  installationId: string;
  localUid: number;
  generation: string;
};

export type AdapterPairingPrepareInput = {
  code: string;
  installationId: string;
  localUid: number;
  operationId: string;
  canonicalOrigin: string;
};

export type AdapterPairingPreparation = {
  candidate: AdapterPairingCandidate;
  route: AdapterPairingRoute;
  previousRoute?: AdapterPairingRoute;
};

export type AdapterPairingActivateInput = {
  code: string;
  operationId: string;
  route: AdapterPairingRoute;
  canonicalOrigin: string;
};

export type AdapterPairingFinalizeInput = AdapterPairingActivateInput;

export type AdapterPairingDisconnectInput = {
  operationId: string;
  installationId: string;
  accountId: string;
  actorId: string;
  surfaceId: string;
  localUid: number;
  generation: string;
};

export type AdapterPairingDisconnectResult = {
  disconnected: boolean;
};

/** A code the Kernel minted for one of its owners; the adapter keeps it until someone sends it. */
export type AdapterPairingLinkInput = {
  code: string;
  localUid: number;
  canonicalOrigin: string;
  expiresAt: number;
};

export type AdapterPairingLink = {
  /**
   * Opens the messenger with the code ready to send to the platform account: an `https:` address,
   * or an `sms:` link to one number in E.164 for a messenger only Messages opens.
   */
  url: string;
};

/** Optional private RPC surface for platform-owned shared adapter accounts. */
export interface AdapterPairingWorkerInterface {
  adapterPairingInfo(
    installation: AdapterInstallationContext,
  ): Promise<AdapterPairingInfo>;
  adapterPairingInspect(
    installation: AdapterInstallationContext,
    code: string,
  ): Promise<AdapterPairingCandidate>;
  adapterPairingPrepare(
    installation: AdapterInstallationContext,
    input: AdapterPairingPrepareInput,
  ): Promise<AdapterPairingPreparation>;
  adapterPairingActivate(
    installation: AdapterInstallationContext,
    input: AdapterPairingActivateInput,
  ): Promise<AdapterPairingPreparation>;
  adapterPairingFinalize(
    installation: AdapterInstallationContext,
    input: AdapterPairingFinalizeInput,
  ): Promise<AdapterPairingPreparation>;
  adapterPairingDisconnect(
    installation: AdapterInstallationContext,
    input: AdapterPairingDisconnectInput,
  ): Promise<AdapterPairingDisconnectResult>;
  /** Present when the descriptor declares `pairingLinks`. */
  adapterPairingLink?(
    installation: AdapterInstallationContext,
    input: AdapterPairingLinkInput,
  ): Promise<AdapterPairingLink>;
}

/** Validate one live account status returned by an adapter worker. */
export function isAdapterAccountStatus(value: JsonValue): value is AdapterAccountStatus {
  return adapterAccountStatusSchema.safeParse(value).success;
}

/** Validate the complete private status RPC result before persisting it. */
export function isAdapterWorkerStatusResult(
  value: JsonValue,
): value is AdapterAccountStatus[] {
  return z.array(adapterAccountStatusSchema).safeParse(value).success;
}

/** Frames exchanged with adapter workers over Workers RPC carry byte-stream bodies. */
export type AdapterGatewayRequestFrame = RequestEnvelope<BinaryBody>;
export type AdapterGatewayResponseFrame = ResponseEnvelope<BinaryBody>;
export type AdapterGatewaySignalFrame = SignalEnvelope;
export type AdapterGatewayFrame = FrameEnvelope<BinaryBody>;
export const adapterGatewayFrameSchema = bodyFrameSchemas.frame;

/** Gateway RPC surface consumed by adapter workers through a service binding. */
export interface AdapterGatewayInterface<Frame = AdapterGatewayFrame> {
  serviceFrame(
    installation: AdapterInstallationContext,
    frame: Frame,
  ): Promise<Frame | null>;
  linkedPeerFrame(
    installation: AdapterInstallationContext,
    context: AdapterLinkedPeerContext,
    frame: Frame,
  ): Promise<Frame | null>;
}

/** The name a person knows a messenger by, from its adapter id. */
export function adapterDisplayName(adapter: string): string {
  if (adapter === "whatsapp") return "WhatsApp";
  if (adapter === "imessage") return "iMessage";
  return adapter.charAt(0).toUpperCase() + adapter.slice(1);
}
