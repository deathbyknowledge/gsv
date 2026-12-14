import { exceptionDiagnosticsSchema, type ExceptionDiagnostics } from "../../diagnostics.js";
import type {
  AdapterAccountStatus,
  AdapterConnectConfig,
  AdapterDeliveryRefusal,
  AdapterInboundMessage,
  AdapterInboundResult,
  AdapterMedia,
  AdapterSendAction,
  AdapterSurface,
} from "../adapters";
import type { AdapterServiceDescriptor } from "../../services/adapters";
import {
  adapterConnectChallengeSchema,
  adapterDeliveryRefusalSchema,
  adapterMediaSchema,
  adapterSendActionSchema,
  adapterSurfaceSchema,
  type AdapterConnectChallenge,
} from "../adapters";
import type { JsonValue } from "../json";
import { messageChoicesSchema } from "../message-choices";
import * as z from "zod/mini";

const nonEmptyStringSchema = z.string().check(z.minLength(1));

export type AdapterConnectArgs = {
  adapter: string;
  accountId: string;
  config?: AdapterConnectConfig;
};

export const adapterConnectResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    adapter: nonEmptyStringSchema,
    accountId: nonEmptyStringSchema,
    connected: z.boolean(),
    authenticated: z.boolean(),
    message: z.optional(z.string()),
    challenge: z.optional(adapterConnectChallengeSchema),
  }),
  z.strictObject({
    ok: z.literal(false),
    error: nonEmptyStringSchema,
    challenge: z.optional(adapterConnectChallengeSchema),
  }),
]);

export type AdapterConnectResult =
  | {
      ok: true;
      adapter: string;
      accountId: string;
      connected: boolean;
      authenticated: boolean;
      message?: string;
      challenge?: AdapterConnectChallenge;
    }
  | {
      ok: false;
      error: string;
      challenge?: AdapterConnectChallenge;
    };

/** Validate the complete public `adapter.connect` result at a client boundary. */
export function isAdapterConnectResult(value: JsonValue): value is AdapterConnectResult {
  return adapterConnectResultSchema.safeParse(value).success;
}

export type AdapterDisconnectArgs = {
  adapter: string;
  accountId: string;
};

export type AdapterDisconnectResult =
  | {
      ok: true;
      adapter: string;
      accountId: string;
      message?: string;
    }
  | {
      ok: false;
      error: string;
    };

export type AdapterSendArgs = {
  adapter: string;
  accountId: string;
  /** Stable idempotency key. Omitted for a new one-shot explicit send. */
  deliveryId?: string;
  surface: AdapterSurface;
  text: string;
  replyToId?: string;
  media?: AdapterMedia[];
  /** Something to open from the message: a button where the messenger has one, a line of text where it doesn't. */
  action?: AdapterSendAction;
  /** Replies the person can tap: buttons where the messenger has them, a numbered list where it doesn't. */
  choices?: string[];
  /** Acknowledge that this separate send intentionally duplicates the active run's directed endpoint. */
  also?: boolean;
};

export const adapterSendArgsSchema = z.strictObject({
  adapter: nonEmptyStringSchema,
  accountId: nonEmptyStringSchema,
  deliveryId: z.optional(nonEmptyStringSchema),
  surface: adapterSurfaceSchema,
  text: z.string(),
  replyToId: z.optional(z.string()),
  media: z.optional(z.array(adapterMediaSchema)),
  action: z.optional(adapterSendActionSchema),
  choices: z.optional(messageChoicesSchema),
  also: z.optional(z.boolean()),
});

export type AdapterSendResult =
  | {
      ok: true;
      diagnostics?: ExceptionDiagnostics;
      adapter: string;
      accountId: string;
      surfaceId: string;
      deliveryId: string;
      messageId?: string;
      /** Every provider message of a delivery the messenger split, in sending order. */
      messageIds?: string[];
      deliveryState?: "sent" | "deduplicated" | "ambiguous";
    }
  | {
      ok: false;
      error: string;
      diagnostics?: ExceptionDiagnostics;
      /** Stable id to reuse when reconciling or retrying this delivery. */
      deliveryId?: string;
      /** True only when retrying the same deliveryId is safe. */
      retryable?: boolean;
      /** Why the messenger refused it, where the sender can act on it. */
      reason?: AdapterDeliveryRefusal;
    };

export const adapterSendResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true),
    diagnostics: z.optional(exceptionDiagnosticsSchema),
    adapter: nonEmptyStringSchema,
    accountId: nonEmptyStringSchema,
    surfaceId: z.string(),
    deliveryId: nonEmptyStringSchema,
    messageId: z.optional(z.string()),
    messageIds: z.optional(z.array(z.string())),
    deliveryState: z.optional(z.enum(["sent", "deduplicated", "ambiguous"])),
  }),
  z.strictObject({
    ok: z.literal(false),
    error: nonEmptyStringSchema,
    diagnostics: z.optional(exceptionDiagnosticsSchema),
    deliveryId: z.optional(z.string()),
    retryable: z.optional(z.boolean()),
    reason: z.optional(adapterDeliveryRefusalSchema),
  }),
]);

export type AdapterStatusArgs = {
  adapter: string;
  accountId?: string;
};

export type AdapterStatusResult = {
  adapter: string;
  accounts: AdapterAccountStatus[];
};

export type AdapterListArgs = Record<string, never>;

export type AdapterListEntry = {
  adapter: string;
  available: boolean;
  /** The deployed adapter is ready for its advertised setup flow. */
  enabled: boolean;
  /** This direct human may complete the shared application's identity-link flow. */
  canLink: boolean;
  descriptor?: AdapterServiceDescriptor;
  supportsConnect: boolean;
  supportsDisconnect: boolean;
  supportsSend: boolean;
  supportsStatus: boolean;
  supportsActivity: boolean;
  supportsPairing: boolean;
  accounts: AdapterAccountStatus[];
};

export type AdapterListResult = {
  adapters: AdapterListEntry[];
};

export type AdapterInboundArgs = {
  adapter: string;
  accountId: string;
  /** Stable account-scoped identity for the complete provider event. */
  deliveryId: string;
  /** Adapter-owned peer-route generation for relink-fenced ingress. */
  routeGeneration?: string;
  message: AdapterInboundMessage;
};

export type AdapterInboundSyscallResult = AdapterInboundResult;

export type AdapterStateUpdateArgs = {
  adapter: string;
  accountId: string;
  status: AdapterAccountStatus;
};

export type AdapterStateUpdateResult = {
  ok: true;
};

export const adapterStateUpdateResultSchema = z.strictObject({
  ok: z.literal(true),
});

export type AdapterPairInfoArgs = {
  adapter: string;
};

export type AdapterPairInfoResult = {
  adapter: string;
  accountId: string;
  configured: boolean;
  botUsername?: string;
  installUrl?: string;
  instructions?: string;
  /** Calling codes the provider keeps this account from messaging, so pairing cannot complete from there. */
  unreachableCallingCodes?: string[];
  /** The person connects by sending a code from a link `adapter.pair.create` makes, not by pasting one the platform sends. */
  pairingLinks?: boolean;
  /** Opens this messenger's setup in Ship, for sending to its owner. It carries no code. */
  setupUrl?: string;
};

export type AdapterPairCreateArgs = {
  adapter: string;
};

/** A single-use link: the messenger account that sends its code connects to the caller. */
export type AdapterPairCreateResult = {
  adapter: string;
  /** The code inside the link, for sending by hand when the link cannot open the messenger. */
  code: string;
  /** Opens the messenger with the code ready to send to the platform account: `https:`, or `sms:` to one number. */
  url: string;
  createdAt: number;
  expiresAt: number;
};

export type AdapterPairInspectArgs = {
  adapter: string;
  code: string;
};

export type AdapterPairInspectResult = {
  adapter: string;
  accountId: string;
  actorId: string;
  surfaceId: string;
  routeScope?: "surface" | "actor";
  actorName?: string;
  actorHandle?: string;
  expiresAt: number;
  linked: boolean;
};

export type AdapterPairConfirmArgs = AdapterPairInspectArgs;

export type AdapterPairConfirmResult = {
  paired: true;
  adapter: string;
  accountId: string;
  actorId: string;
  surfaceId: string;
  uid: number;
};

export type AdapterPairDisconnectArgs = {
  adapter: string;
  accountId: string;
  actorId: string;
};

export type AdapterPairDisconnectResult = {
  disconnected: boolean;
  adapter: string;
  accountId: string;
  actorId: string;
};
