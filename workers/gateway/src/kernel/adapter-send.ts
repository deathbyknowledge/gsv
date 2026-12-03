import type {
  AdapterMedia,
  AdapterDeliveryContext,
  AdapterSurface,
} from "../adapter-interface";
import type {
  AdapterDeliveryRefusal,
  AdapterMessageDestination,
  AdapterSendArgs,
  AdapterSendResult,
  BinaryBody,
} from "@humansandmachines/gsv/protocol";
import {
  adapterDisplayName,
  binaryBodySchema,
  cancelBinaryBody,
  adapterSendResultSchema,
  validateAdapterMediaBody,
} from "@humansandmachines/gsv/protocol";
import {
  emitTelemetry,
  exceptionDiagnostics,
  sanitizeExceptionDiagnostics,
} from "@humansandmachines/gsv/telemetry";
import * as z from "zod/mini";
import { principalOf,
  resolveCallerOwnerUid,
  type KernelContext,
} from "./context";
import type {
  RequestFrame,
} from "../protocol/frames";
import {
  assertAdapterMessageDestinationAccess,
  identityLinkAllowsSurface,
  identityLinkRouteGeneration,
  normalizeAdapterMessageDestination,
  normalizeAdapterSurface,
} from "./adapter-destinations";
import {
  MAX_MESSAGE_MEDIA_ITEMS,
  MAX_MESSAGE_MEDIA_PART_BYTES,
  MAX_MESSAGE_MEDIA_TOTAL_BYTES,
} from "../shared/message-media-limits";
import {
  logAdapterBoundaryFailure,
  resolveAdapterService,
} from "./adapter-service";

/** Outbound adapter delivery: adapter.send and Kernel-initiated destination delivery. */
const adapterFrameBodySchema = z.object({ body: binaryBodySchema });

export type AdapterDeliveryPresentation = {
  processId: string;
  runId: string;
  processMode?: AdapterDeliveryContext["processMode"];
  shipDisplaced?: boolean;
  hil?: AdapterDeliveryContext["hil"];
};

const adapterSurfaceKindSchema = z.enum(["dm", "group", "channel", "thread"]);

const optionalStringSchema = z.optional(z.string());

const optionalBooleanSchema = z.optional(z.boolean());

function adapterSendBoundaryError(args: AdapterSendArgs): string | null {
  if (!adapterSurfaceKindSchema.safeParse(args.surface?.kind).success) {
    return "surface.kind is invalid";
  }
  if (!z.string().check(z.minLength(1)).safeParse(args.surface?.id).success) {
    return "surface.id is required";
  }
  if (!z.string().safeParse(args.text).success) {
    return "text must be a string";
  }
  if (!optionalStringSchema.safeParse(args.replyToId).success) {
    return "replyToId must be a string";
  }
  if (!optionalBooleanSchema.safeParse(args.also).success) {
    return "also must be a boolean";
  }
  if (!optionalStringSchema.safeParse(args.deliveryId).success) {
    return "Adapter deliveryId is invalid";
  }
  return null;
}

export async function handleAdapterSend(
  args: AdapterSendArgs,
  ctx: KernelContext,
  body?: BinaryBody,
): Promise<AdapterSendResult> {
  const boundaryError = adapterSendBoundaryError(args);
  if (boundaryError) return rejectAdapterSend(body, boundaryError);

  const adapter = args.adapter.trim().toLowerCase();
  const accountId = args.accountId.trim();

  if (!adapter) return rejectAdapterSend(body, "adapter is required");
  if (!accountId) return rejectAdapterSend(body, "accountId is required");
  let surface: AdapterSurface;
  try {
    surface = normalizeAdapterSurface(args.surface);
  } catch (error) {
    return rejectAdapterSend(
      body,
      error instanceof Error ? error.message : String(error),
    );
  }
  if (!args.also && isCurrentAutomaticReplyDestination(ctx, adapter, accountId, surface)) {
    return rejectAdapterSend(
      body,
      "This target is the current run's directed endpoint. Finish with Message, or use --also to intentionally send a separate message.",
    );
  }
  const destination = authorizeAdapterSendDestination(ctx, adapter, accountId, surface);
  if (!destination.ok) {
    return rejectAdapterSend(body, destination.error);
  }

  return deliverAdapterMessage({
    ...args,
    adapter,
    accountId,
    surface,
    actorId: destination.actorId,
    routeGeneration: destination.routeGeneration,
    replyToId: args.replyToId?.trim() || undefined,
  }, ctx, body);
}

/**
 * Deliver to a trusted, Kernel-resolved adapter destination. This deliberately
 * bypasses the explicit-send duplicate guard while still rechecking that the
 * linked actor belongs to the destination owner.
 */
export async function deliverAdapterDestination(
  destination: AdapterMessageDestination,
  ownerUid: number,
  message: Pick<AdapterSendArgs, "deliveryId" | "text" | "action" | "choices" | "media" | "replyToId"> & {
    routeGeneration?: string;
  },
  ctx: KernelContext,
  body?: BinaryBody,
  presentation?: AdapterDeliveryPresentation,
): Promise<AdapterSendResult> {
  let normalized: AdapterMessageDestination;
  try {
    normalized = normalizeAdapterMessageDestination(destination);
    assertAdapterMessageDestinationAccess(normalized, ownerUid, ctx);
  } catch (error) {
    await cancelBinaryBody(body, error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  return deliverAdapterMessage({
    adapter: normalized.adapter,
    accountId: normalized.accountId,
    actorId: normalized.actorId,
    surface: normalized.surface,
    ...message,
  }, ctx, body, presentation);
}

async function deliverAdapterMessage(
  args: Pick<AdapterSendArgs, "adapter" | "accountId" | "deliveryId" | "surface" | "text" | "action" | "choices" | "media" | "replyToId"> & {
    actorId?: string;
    routeGeneration?: string;
  },
  ctx: KernelContext,
  body?: BinaryBody,
  presentation?: AdapterDeliveryPresentation,
): Promise<AdapterSendResult> {
  const startedAt = Date.now();
  try {
    const result = await deliverAdapterMessageOwned(args, ctx, body, presentation);
    emitTelemetry(ctx.env, {
      installationId: ctx.installationId,
      component: "gateway",
      event: {
        stream: "operational",
        name: "adapter.delivery.finished",
        properties: {
          adapter: args.adapter.trim().toLowerCase(),
          ...sanitizeExceptionDiagnostics(result.diagnostics ?? {}),
          outcome: result.ok
            ? result.deliveryState ?? "sent"
            : result.retryable
              ? "retryable_error"
              : "rejected",
          hasMedia: Boolean(args.media?.length),
          durationMs: Math.max(0, Date.now() - startedAt),
        },
      },
    });
    return result;
  } catch (error) {
    emitTelemetry(ctx.env, {
      installationId: ctx.installationId,
      component: "gateway",
      event: {
        stream: "operational",
        name: "adapter.delivery.finished",
        properties: {
          adapter: args.adapter.trim().toLowerCase(),
          outcome: "error",
          ...exceptionDiagnostics(error),
          hasMedia: Boolean(args.media?.length),
          durationMs: Math.max(0, Date.now() - startedAt),
        },
      },
    });
    throw error;
  }
}

async function deliverAdapterMessageOwned(
  args: Pick<AdapterSendArgs, "adapter" | "accountId" | "deliveryId" | "surface" | "text" | "action" | "choices" | "media" | "replyToId"> & {
    actorId?: string;
    routeGeneration?: string;
  },
  ctx: KernelContext,
  body?: BinaryBody,
  presentation?: AdapterDeliveryPresentation,
): Promise<AdapterSendResult> {
  const adapter = args.adapter.trim().toLowerCase();
  const accountId = args.accountId.trim();

  let routeGeneration = args.routeGeneration;
  if (args.actorId) {
    const link = ctx.adapters.identityLinks.get(adapter, accountId, args.actorId);
    const currentGeneration = link
      ? identityLinkRouteGeneration(link, args.surface)
      : undefined;
    if (routeGeneration !== undefined && routeGeneration !== currentGeneration) {
      await cancelBinaryBody(body, "Adapter route changed before delivery");
      return {
        ok: false,
        error: "Adapter route changed before delivery",
        retryable: false,
      };
    }
    routeGeneration ??= currentGeneration;
  }

  const deliveryId = args.deliveryId?.trim() || crypto.randomUUID();
  if (deliveryId.length > 200 || !/^[a-zA-Z0-9._:-]+$/.test(deliveryId)) {
    await cancelBinaryBody(body, "Invalid adapter delivery id");
    return { ok: false, error: "Adapter deliveryId is invalid", retryable: false };
  }

  const service = resolveAdapterService(ctx.env, adapter);
  if (!service?.adapterFrame) {
    await cancelBinaryBody(body, `Adapter service unavailable: ${adapter}`);
    return {
      ok: false,
      error: `Adapter service unavailable: ${adapter}`,
      deliveryId,
      retryable: true,
    };
  }

  try {
    validateAdapterMediaBody(args.media, body, {
      maxBytes: MAX_MESSAGE_MEDIA_TOTAL_BYTES,
      maxPartBytes: MAX_MESSAGE_MEDIA_PART_BYTES,
    });
    validateAdapterMediaItems(args.media, "outbound");
    ctx.requestSignal?.throwIfAborted();
  } catch (error) {
    await cancelBinaryBody(body, error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      deliveryId,
      retryable: false,
    };
  }

  const context: AdapterDeliveryContext = {
    deliveryId,
    accountId,
    surface: args.surface,
    ...presentation,
  };
  if (args.actorId) context.actorId = args.actorId;
  if (routeGeneration !== undefined) context.routeGeneration = routeGeneration;
  const request: RequestFrame<"adapter.send"> = {
    type: "req",
    id: crypto.randomUUID(),
    call: "adapter.send",
    args: {
      adapter,
      accountId,
      deliveryId,
      surface: args.surface,
      text: args.text,
      ...(args.action === undefined ? undefined : { action: args.action }),
      ...(args.choices === undefined ? undefined : { choices: args.choices }),
      ...(args.replyToId === undefined ? undefined : { replyToId: args.replyToId }),
      ...(args.media === undefined ? undefined : { media: args.media }),
    },
    ...(body === undefined ? undefined : { body }),
  };
  let responseBody: BinaryBody | undefined;
  try {
    const response = await service.adapterFrame(
      { installationId: ctx.installationId },
      context,
      request,
    );
    const parsedBody = adapterFrameBodySchema.safeParse(response);
    if (parsedBody.success) responseBody = parsedBody.data.body;
    if (!response || response.type !== "res" || response.id !== request.id) {
      return {
        ok: false,
        error: publicAdapterDeliveryError(adapter, true),
        deliveryId,
        retryable: true,
      };
    }
    if (!response.ok) {
      const retryable = response.error?.retryable === true;
      return {
        ok: false,
        error: publicAdapterDeliveryError(adapter, retryable),
        deliveryId,
        retryable,
        diagnostics: exceptionDiagnostics(response.error),
      };
    }
    const decoded = adapterSendResultSchema.safeParse(response.data);
    if (!decoded.success) {
      logAdapterBoundaryFailure("error", "send_frame_invalid_response");
      return {
        ok: false,
        error: `Adapter returned an invalid adapter.send response: ${adapter}`,
        deliveryId,
        retryable: false,
      };
    }
    const result = decoded.data;
    if (!result.ok) {
      return {
        ok: false,
        error: publicAdapterDeliveryError(adapter, result.retryable === true, result.reason),
        deliveryId,
        retryable: result.retryable === true,
        ...(result.reason === undefined ? undefined : { reason: result.reason }),
        diagnostics: sanitizeExceptionDiagnostics(result.diagnostics ?? exceptionDiagnostics(result.error)),
      };
    }
    if (
      result.adapter !== adapter
      || result.accountId !== accountId
      || result.surfaceId !== args.surface.id
      || result.deliveryId !== deliveryId
    ) {
      logAdapterBoundaryFailure("error", "send_frame_mismatched_response");
      return {
        ok: false,
        error: `Adapter returned a mismatched adapter.send response: ${adapter}`,
        deliveryId,
        retryable: false,
      };
    }
    return result;
  } catch (error) {
    return {
      ok: false,
      diagnostics: exceptionDiagnostics(error),
      error: publicAdapterDeliveryError(adapter, true),
      deliveryId,
      retryable: true,
    };
  } finally {
    await Promise.all([
      cancelBinaryBody(responseBody, "adapter.send response body is unsupported"),
      responseBody === body
        ? Promise.resolve()
        : cancelBinaryBody(body, "adapter.send frame completed"),
    ]);
  }
}

/** The Kernel's own words for an adapter failure: provider text stays in diagnostics, and a refusal says what to do. */
function publicAdapterDeliveryError(adapter: string, retryable: boolean, reason?: AdapterDeliveryRefusal): string {
  const name = adapterDisplayName(adapter);
  if (reason === "reply-required") {
    return `${name} delivers this only after the person writes to you again. Reach them another way, or wait until they write.`;
  }
  if (reason === "attachments-need-reply") {
    return `${name} delivers attachments only after the person writes to you again. Send the text without attachments now, and the attachments once they reply.`;
  }
  if (reason === "recipient-unreachable") {
    return `${name} can't deliver here: the person blocked the ${name} account, or the chat is gone. Reach them another way; it works again once they unblock it.`;
  }
  if (reason === "recipient-opted-out") {
    return `${name} can't deliver here: the person turned off messages from the ${name} account, as by sending STOP. Reach them another way, and tell them to send START there to turn it back on.`;
  }
  if (reason === "quota-exhausted") {
    return `${name} has sent all the messages its plan allows for now. It can still answer right after the person writes; reach them another way for anything else.`;
  }
  return retryable
    ? `${name} delivery is temporarily unavailable`
    : `${name} rejected the delivery`;
}

async function rejectAdapterSend(body: BinaryBody | undefined, error: string): Promise<AdapterSendResult> {
  await cancelBinaryBody(body, error);
  return { ok: false, error, retryable: false };
}

function isCurrentAutomaticReplyDestination(
  ctx: KernelContext,
  adapter: string,
  accountId: string,
  surface: AdapterSurface,
): boolean {
  if (!ctx.processId || !ctx.processRunId) {
    return false;
  }
  const route = ctx.runRoutes.get(ctx.processRunId);
  if (route?.kind !== "adapter" || route.processId !== ctx.processId) {
    return false;
  }
  const { destination } = route;
  return destination.adapter === adapter
    && destination.accountId === accountId
    && destination.surface.kind === surface.kind
    && destination.surface.id === surface.id.trim()
    && (destination.surface.threadId ?? "") === (surface.threadId?.trim() ?? "");
}

function authorizeAdapterSendDestination(
  ctx: KernelContext,
  adapter: string,
  accountId: string,
  surface: AdapterSurface,
): { ok: false; error: string } | { ok: true; actorId?: string; routeGeneration?: string } {
  const identity = principalOf(ctx);
  if (!identity || (identity.kind !== "human" && identity.kind !== "service")) {
    return { ok: false, error: "Permission denied" };
  }
  const privileged = identity.kind === "service" || identity.account.uid === 0;
  const ownerUid = privileged ? undefined : resolveCallerOwnerUid(ctx);
  const links = ctx.adapters.identityLinks.list(ownerUid).filter((link) =>
    link.adapter.trim().toLowerCase() === adapter && link.accountId.trim() === accountId
  );
  const matches = links.filter((link) => {
    if (identityLinkAllowsSurface(link, surface)) return true;
    const route = ctx.adapters.surfaceRoutes.get({
      adapter,
      accountId,
      actorId: link.actorId,
      surfaceKind: surface.kind,
      surfaceId: surface.id.trim(),
      threadId: surface.threadId,
    });
    return route?.uid === link.uid;
  });
  if (matches.length > 1) {
    return { ok: false, error: "Adapter destination matches more than one linked actor" };
  }
  const link = matches[0];
  if (!link) {
    return { ok: false, error: "Permission denied" };
  }
  if (ctx.auth.isAccountDisabled(link.uid)) return { ok: false, error: "Permission denied" };
  const routeGeneration = identityLinkRouteGeneration(link, surface);
  if (link.metadata?.managed === true && routeGeneration === undefined) {
    return { ok: false, error: "Adapter destination has no current route generation" };
  }
  return { ok: true, actorId: link.actorId, routeGeneration };
}

export function validateAdapterMediaItems(
  media: AdapterMedia[] | undefined,
  direction: "inbound" | "outbound",
): void {
  if (media === undefined) return;
  if (!Array.isArray(media)) {
    throw new Error("Adapter media must be an array");
  }
  if (media.length > MAX_MESSAGE_MEDIA_ITEMS) {
    throw new Error(`Adapter media exceeds item limit (${MAX_MESSAGE_MEDIA_ITEMS})`);
  }

  for (const item of media) {
    if (!item || !["image", "audio", "video", "document"].includes(item.type)) {
      throw new Error("Adapter media has an invalid type");
    }
    if (!item.mimeType.trim()) {
      throw new Error("Adapter media requires mimeType");
    }
    if (item.size !== undefined && (!Number.isSafeInteger(item.size) || item.size < 0)) {
      throw new Error("Adapter media size must be a non-negative safe integer");
    }
    if (item.duration !== undefined && (!Number.isFinite(item.duration) || item.duration < 0)) {
      throw new Error("Adapter media duration must be a non-negative number");
    }
    if (item.body && item.size !== undefined && item.size !== item.body.length) {
      throw new Error("Adapter media size must match its binary body length");
    }
    if (direction === "inbound" && !item.body) {
      throw new Error("Inbound adapter media must include a binary body");
    }
    if (direction === "outbound" && !item.body && !item.url?.trim()) {
      throw new Error("Outbound adapter media must include a URL or binary body");
    }
    if (item.url) {
      let url: URL;
      try {
        url = new URL(item.url);
      } catch {
        throw new Error("Adapter media URL is invalid");
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new Error("Adapter media URL must use HTTP or HTTPS");
      }
    }
  }
}
