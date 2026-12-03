import { exceptionDiagnostics } from "../../../../packages/gsv/src/diagnostics.js";
import { AdapterRetirement, sameAdapterDataOwner, type AdapterDataOwner, type AdapterDataScope } from "../../shared/src/retirement";
import { AdapterPeerRetirement } from "../../shared/src/peer-retirement";
import type { InstallationDeletionRequest } from "../../../../packages/gsv/src/services/lifecycle.js";
import type { InstallationDirectoryService } from "../../../../packages/gsv/src/services/directory.js";
import type { AdapterDeliveryRefusal } from "../../../../packages/gsv/src/protocol/adapters.js";
import { DurableObject } from "cloudflare:workers";
import {
  DeliveryLedger,
  fingerprintOutboundDelivery,
  MAX_DELIVERY_MESSAGE_IDS,
  type DeliveryFailureKind,
} from "../../shared/src/delivery-ledger";
import {
  adapterInboundRequiresPairing,
  adapterInboundResultDisposition,
  InboundDeliveryLedger,
  type InboundDeliveryAttempt,
  type InboundDeliveryDisposition,
} from "../../shared/src/inbound-delivery";
import { runAdapterHilSqlMigrations } from "../../shared/src/schema/migrations";
import { callAdapterGateway, type AdapterGatewayBinding } from "../../shared/src/gateway-rpc";
import {
  cancelBinaryBody,
  readAdapterMediaBody,
  SAFE_MATERIALIZED_MEDIA_PART_BYTES,
  SAFE_MATERIALIZED_MEDIA_TOTAL_BYTES,
  validateAdapterMediaBody,
  type AdapterMediaBundle,
} from "../../shared/src/media-body";
import type { AdapterPairingLinkBinding } from "../../shared/src/pairing-claim";
import { messageChoicesText, messageChoiceTaken } from "../../../../packages/gsv/src/protocol/message-choices.js";
import { isPairingLinkMessage, messengerSignupUrl, pairingLinkCode, shipHost } from "../../shared/src/pairing-link";
import {
  answersLinkMove,
  keepsLink,
  platformReplies,
  replyLanguageFromPhoneNumber,
  type PlatformReplies,
} from "../../shared/src/platform-replies";
import type {
  AdapterOutboundMessage,
  AdapterDeliveryContext,
  AdapterPairingActivateInput,
  AdapterPairingCandidate,
  AdapterPairingDisconnectInput,
  AdapterPairingPreparation,
  AdapterPairingPrepareInput,
  AdapterPairingRoute,
  AdapterSendResult,
  AdapterSurface,
  BinaryBody,
} from "./types";
import type { AdapterPeerRoute } from "../../shared/src/pairing-route";
import type { ManagedIMessagePairing, ManagedIMessagePairingEnv } from "./managed-pairing";
import { handleDigits, sendblueFromNumber, type ManagedIMessageConfigEnv } from "./managed-config";
import {
  downloadSendblueMedia,
  markSendblueRead,
  SendblueApiError,
  sendSendblueMessage,
  sendSendblueReaction,
  sendSendblueTyping,
  uploadSendblueFile,
  type SendblueCredentials,
  type SendblueFetch,
  type SendblueMessage,
} from "./sendblue-api";
import {
  handleIMessageApprovalAnswer,
  IMESSAGE_APPROVAL_ANSWER_MS,
  imessageApprovalAnswer,
  prepareIMessageApproval,
} from "./imessage-approval";
import { loadIMessageInboundMedia, type IMessageInboundMediaSource } from "./imessage-inbound-media";
import { composeIMessageParts, uploadFilename } from "./imessage-messages";
import { smsOnlyReply } from "./imessage-replies";
import {
  isManagedIMessagePairCommand,
  type IMessageEventSource,
  type ManagedIMessageInbound,
  type ManagedIMessagePeerEvent,
} from "./sendblue-webhook";
import {
  activateManagedIMessagePairing,
  disconnectManagedIMessagePeer,
  finalizeManagedIMessagePairing,
  MANAGED_IMESSAGE_ACCOUNT_ID,
  observeIMessageEvent,
  openApproval,
  pairingCandidate,
  prepareManagedIMessagePairing,
  type ManagedIMessagePeerState,
} from "./managed-peer-state";

export interface ManagedIMessagePeerEnv extends ManagedIMessagePairingEnv, ManagedIMessageConfigEnv {
  GATEWAY: Fetcher & AdapterGatewayBinding & ManagedIMessagePairingEnv["GATEWAY"];
  MANAGED_IMESSAGE_PAIRING: DurableObjectNamespace<ManagedIMessagePairing>;
  ACCOUNTS: InstallationDirectoryService;
  /** Tests stand a fake Sendblue here; production calls Sendblue directly. */
  SENDBLUE_API?: Fetcher;
}

type InboundPayload =
  | { kind: "message"; inbound: ManagedIMessageInbound; routeGeneration?: string }
  | { kind: "sms"; source: IMessageEventSource; deliveryId: string };

type ResponseContext =
  | { kind: "platform"; claimId?: string; routeGeneration?: string | null }
  | { kind: "installation"; installationId: string; generation: string };

type DeliveryOptions = { paragraphs?: boolean };
/** What a platform reply answers: one of the person's messages. */
type Answerable = { deliveryId: string; actorId: string; surfaceId: string; messageId?: string };
type ManagedPairingStub = { bind(surfaceId: string): Promise<AdapterPairingLinkBinding | null> };
/** A link code bound to this sender, as the Kernel redeems it. */
type BoundLink = Pick<AdapterPairingLinkBinding, "claimId" | "expiresAt" | "installationId"> & { code: string };
type ReactionOutcome = "applied" | "ambiguous" | "throttled" | "failed";

const STATE_KEY = "managed_imessage_peer:v1:state";
const INBOUND_PREFIX = "managed_imessage_peer:v1:inbound:";
/** Ship's tapback on the message it is working on. */
const WORKING_TAPBACK = "👀";
/** How often a sender hears how to connect, or that only iMessage reaches Ship; messages between are quiet. */
const HINT_INTERVAL_MS = 10 * 60 * 1000;
const INBOUND_WAKE_DELAY_MS = 25;
const INBOUND_RETRY_DELAY_MS = 10_000;
const INBOUND_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const INBOUND_MAX_RECORDS = 4_096;
/** A file the CDN keeps failing to hand over is given up on after this, so later messages move on. */
const MEDIA_RETRY_LIMIT_MS = 10 * 60 * 1000;

export class ManagedIMessagePeer extends DurableObject<ManagedIMessagePeerEnv> {
  private readonly retirement = new AdapterRetirement(this.ctx.storage);
  private readonly lifecycle: AdapterPeerRetirement<ManagedIMessagePeerState>;
  private readonly deliveries: DeliveryLedger;
  private readonly inboundDeliveries: InboundDeliveryLedger<InboundPayload, ResponseContext>;
  private workingReaction: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: ManagedIMessagePeerEnv) {
    super(ctx, env);
    runAdapterHilSqlMigrations(ctx.storage);
    this.deliveries = new DeliveryLedger(this.ctx.storage, { retirement: this.retirement });
    this.inboundDeliveries = new InboundDeliveryLedger(this.ctx.storage, INBOUND_PREFIX, {
      retirement: this.retirement,
      completedRetentionMs: INBOUND_RETENTION_MS,
      maxRecords: INBOUND_MAX_RECORDS,
    });
    this.lifecycle = new AdapterPeerRetirement(ctx.storage, this.retirement, {
      stateKey: STATE_KEY, inboundPrefix: INBOUND_PREFIX, inbound: this.inboundDeliveries,
      outbound: this.deliveries, hil: true,
      identity: (state) => ({ name: `managed:${state.surfaceId}`, understood: state.version === 1 && Boolean(state.actorId && state.surfaceId) }),
    });
  }

  async inspectInstallationResource(installationId: string) { return await this.lifecycle.inspect(installationId); }
  async quiesceInstallation(input: InstallationDeletionRequest) {
    const receipt = await this.lifecycle.quiesce(input);
    // A retired route can no longer stop its run's 👀, so quiescence clears it like a relink.
    await this.clearWorkingReactionAfterRouteChange();
    return receipt;
  }
  async eraseInstallation(input: InstallationDeletionRequest) { return await this.lifecycle.erase(input); }
  async installationDeletionStatus(input: InstallationDeletionRequest) { return await this.lifecycle.status(input); }

  /** Records one message and returns at once, well inside Sendblue's 45 seconds. */
  async handleWebhook(event: ManagedIMessagePeerEvent): Promise<{ ok: true }> {
    const now = Date.now();
    const source = event.kind === "message" ? event.inbound : event.source;
    const deliveryId = event.kind === "message" ? event.inbound.deliveryId : event.deliveryId;
    const state = await this.ctx.storage.transaction(async (txn) => {
      const current = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
      if (current && await this.inboundDeliveries.isRecorded(deliveryId, txn)) return current;
      // An SMS never names the person's latest iMessage, which tapbacks and quotes answer.
      const next = observeIMessageEvent(current, source, event.kind === "message" ? event.inbound.messageId : undefined, now);
      await txn.put(STATE_KEY, next);
      return next;
    });
    const route = state.activeRoute;
    if (route && this.retirement.retired(route)) return { ok: true };
    const payload: InboundPayload = event.kind === "message"
      ? { kind: "message", inbound: event.inbound, routeGeneration: route?.generation }
      : { kind: "sms", source: event.source, deliveryId };
    await this.inboundDeliveries.enqueueAndArm(deliveryId, payload, now + INBOUND_WAKE_DELAY_MS, route ?? null);
    // Connecting, or answering whether to move to another Ship, goes ahead of the queue, so a
    // reply still waiting on Sendblue or the Ship does not hold it up.
    const text = event.kind === "message" ? event.inbound.text : "";
    const ahead = isManagedIMessagePairCommand(text) || pairingLinkCode(text) !== null || answersMove(state, text);
    this.ctx.waitUntil((async () => {
      if (ahead) await this.attemptInbound(deliveryId);
      await this.drainInbound();
    })());
    return { ok: true };
  }

  async sendMessage(
    installationId: string,
    message: AdapterOutboundMessage,
    body?: BinaryBody,
    context?: AdapterDeliveryContext,
  ): Promise<AdapterSendResult> {
    let state: ManagedIMessagePeerState;
    try {
      state = await this.requireState();
    } catch (error) {
      await cancelBinaryBody(body, error);
      throw error;
    }
    const route = state.activeRoute;
    if (!route || route.installationId !== installationId || !message.routeGeneration || route.generation !== message.routeGeneration) {
      await cancelBinaryBody(body, "iMessage route changed before delivery");
      return { ok: false, error: "iMessage route changed before delivery" };
    }
    try {
      this.retirement.requireLive(route);
      const prompt = context?.hil ? await prepareIMessageApproval(this.ctx.storage, context, context.hil, route) : null;
      if (prompt) {
        // Open before it goes out, so an answer that overtakes this delivery's receipt still settles it.
        await this.updateState((latest) => ({
          ...latest,
          approval: { token: prompt.token, generation: route.generation, expiresAt: Date.now() + IMESSAGE_APPROVAL_ANSWER_MS },
        }));
      }
      const result = await this.deliverMessage(
        prompt ? { ...message, text: prompt.text } : message,
        { kind: "installation", installationId, generation: message.routeGeneration },
        body,
      );
      if (prompt && !result.ok && !result.ambiguous) await this.closeApproval(prompt.token);
      return result;
    } catch (error) {
      await cancelBinaryBody(body, error);
      throw error;
    }
  }

  /**
   * Ship is working on `messageId`, the message that started run `runId`: put 👀 on it and show
   * the typing dots. A stop takes the 👀 off only while that run still owns it, and ends the dots.
   */
  async setWorking(
    installationId: string,
    surface: AdapterSurface,
    actorId: string,
    routeGeneration: string,
    active: boolean,
    runId: string,
    messageId?: string,
  ): Promise<{ accepted: boolean }> {
    const state = await this.requireState();
    if (!ownsDestination(state, surface, actorId)) throw new Error("Managed iMessage destination does not match this peer");
    if (state.activeRoute?.installationId !== installationId || state.activeRoute.generation !== routeGeneration) {
      // Stopping never fails: a stale route has nothing of this run left to clear.
      return { accepted: !active };
    }
    const owner = { installationId, generation: routeGeneration };
    const release = this.retirement.start(owner);
    try {
      await this.setTypingIndicator(state, active ? "start" : "stop", owner);
      await this.moveWorkingReaction(active ? messageId : undefined, runId, owner);
    } finally { release(); }
    return { accepted: true };
  }

  /** Shows the typing dots before a delivery; the message they announce ends them. */
  async setTyping(installationId: string, surface: AdapterSurface, actorId: string, routeGeneration: string): Promise<{ accepted: boolean }> {
    const state = await this.requireState();
    if (!ownsDestination(state, surface, actorId)) throw new Error("Managed iMessage destination does not match this peer");
    if (state.activeRoute?.installationId !== installationId || state.activeRoute.generation !== routeGeneration) return { accepted: false };
    const owner = { installationId, generation: routeGeneration };
    const release = this.retirement.start(owner);
    try {
      await this.setTypingIndicator(state, "start", owner);
    } finally { release(); }
    return { accepted: true };
  }

  async inspectPairing(claimId: string, expiresAt: number): Promise<AdapterPairingCandidate> {
    const state = await this.requireState();
    const pairing = state.pairing;
    if (!pairing || pairing.claimId !== claimId || pairing.expiresAt !== expiresAt) throw new Error("Pairing code is invalid");
    if (pairing.status === "pending" && pairing.expiresAt <= Date.now()) throw new Error("Pairing code expired");
    return pairingCandidate(state, pairing.expiresAt);
  }

  async preparePairing(claimId: string, expiresAt: number, input: AdapterPairingPrepareInput): Promise<AdapterPairingPreparation> {
    const route: AdapterPeerRoute = {
      installationId: requireOpaque(input.installationId, "installationId"),
      localUid: requireLocalUid(input.localUid),
      generation: crypto.randomUUID(),
      canonicalOrigin: requireCanonicalOrigin(input.canonicalOrigin),
      linkedAt: Date.now(),
    };
    const current = await this.requireState();
    this.retirement.requireLive(route);
    await this.env.IMESSAGE_INSTALLATIONS.getByName(route.installationId).registerResource({ kind: "adapter-peer", name: `managed:${current.surfaceId}`, objectId: this.ctx.id.toString(), generation: route.generation });
    return await this.ctx.storage.transaction(async (txn) => {
      this.retirement.requireLive(route);
      const state = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
      if (!state) throw new Error("Managed iMessage peer is not initialized");
      const existing = state.pairing?.preparedRoute;
      const replayed = state.pairing?.operationId === input.operationId ? existing : undefined;
      if (replayed && (replayed.installationId !== route.installationId || replayed.localUid !== route.localUid)) throw new Error("Pairing operation identity changed");
      const prepared = prepareManagedIMessagePairing(state, {
        claimId,
        expiresAt,
        operationId: requireOpaque(input.operationId, "operationId"),
        route: replayed ?? route,
        now: Date.now(),
      });
      await txn.put(STATE_KEY, prepared.state);
      return prepared.preparation;
    });
  }

  async activatePairing(claimId: string, expiresAt: number, input: AdapterPairingActivateInput): Promise<AdapterPairingPreparation> {
    const route = routeWithOrigin(input.route, input.canonicalOrigin);
    return await this.ctx.storage.transaction(async (txn) => {
      this.retirement.requireLive(route);
      const state = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
      if (!state) throw new Error("Managed iMessage peer is not initialized");
      const activated = activateManagedIMessagePairing(state, { claimId, expiresAt, operationId: requireOpaque(input.operationId, "operationId"), route });
      await txn.put(STATE_KEY, activated.state);
      return activated.preparation;
    });
  }

  async finalizePairing(claimId: string, expiresAt: number, input: AdapterPairingActivateInput): Promise<AdapterPairingPreparation> {
    const route = routeWithOrigin(input.route, input.canonicalOrigin);
    const result = await this.ctx.storage.transaction(async (txn) => {
      this.retirement.requireLive(route);
      const state = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
      if (!state) throw new Error("Managed iMessage peer is not initialized");
      const finalized = finalizeManagedIMessagePairing(state, { claimId, expiresAt, operationId: requireOpaque(input.operationId, "operationId"), route });
      if (finalized.changed) await txn.put(STATE_KEY, finalized.state);
      return finalized;
    });
    if (result.changed) await this.clearWorkingReactionAfterRouteChange();
    return result.preparation;
  }

  async sendPairingConfirmation(operationId: string, canonicalOrigin: string): Promise<void> {
    const state = await this.requireState();
    const route = state.activeRoute;
    if (!route || state.pairing?.operationId !== operationId) return;
    const result = await this.deliverMessage({
      deliveryId: `managed-paired:${operationId}`,
      surface: { kind: "dm", id: state.surfaceId },
      actorId: state.actorId,
      text: replies(state).connected(requireCanonicalOrigin(canonicalOrigin)),
    }, { kind: "installation", installationId: route.installationId, generation: route.generation });
    if (!result.ok && result.retryable) throw new Error("Pairing confirmation should be retried");
  }

  async disconnect(input: AdapterPairingDisconnectInput): Promise<{ disconnected: boolean }> {
    const result = await this.ctx.storage.transaction(async (txn) => {
      this.retirement.requireLive(input);
      const state = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
      if (!state) return { disconnected: false };
      if (state.actorId !== input.actorId || state.surfaceId !== input.surfaceId) throw new Error("Managed iMessage peer identity mismatch");
      const next = disconnectManagedIMessagePeer(state, { operationId: requireOpaque(input.operationId, "operationId"), route: parseRoute(input) });
      if (next.state !== state) await txn.put(STATE_KEY, next.state);
      return { disconnected: next.disconnected };
    });
    if (result.disconnected) await this.clearWorkingReactionAfterRouteChange();
    return result;
  }

  async alarm(): Promise<void> {
    await this.drainInbound();
    await this.inboundDeliveries.armIfPending(Date.now() + INBOUND_RETRY_DELAY_MS);
  }

  private async drainInbound(): Promise<void> {
    await this.inboundDeliveries.drain(async (deliveryId) => await this.attemptInbound(deliveryId));
  }

  private async attemptInbound(deliveryId: string): Promise<InboundDeliveryAttempt> {
    const result = await this.inboundDeliveries.attempt(
      deliveryId,
      async (payload) => await this.forwardInbound(payload),
      async (message, context) => await this.deliverMessage(message, context ?? { kind: "platform" }, undefined, { paragraphs: false }),
    );
    if (result.state === "pending") await this.inboundDeliveries.arm(Date.now() + INBOUND_RETRY_DELAY_MS);
    return result;
  }

  private async forwardInbound(payload: InboundPayload): Promise<InboundDeliveryDisposition<ResponseContext>> {
    if (payload.kind === "sms") return await this.smsResponse(payload);
    const { inbound } = payload;
    const state = await this.requireState();
    if (!payload.routeGeneration) {
      // Nobody is linked yet: the platform answers on its own behalf.
      if (inbound.unsupportedContent) {
        return platformResponse(inbound, `managed-unsupported:${inbound.deliveryId}`, replies(state).unsupported, { kind: "platform" });
      }
      return await this.linkResponse(inbound, null) ?? await this.pairingResponse(inbound, null, false);
    }
    const active = state.activeRoute;
    const route = active && !this.retirement.retired(active) && active.generation === payload.routeGeneration ? active : null;
    // A link's code, or the answer to moving, is the platform's to settle even once the route that
    // admitted it has changed, so a retry still finishes a connection that replaced that route.
    const link = await this.linkResponse(inbound, active?.generation ?? payload.routeGeneration);
    if (link) return link;
    if (!route) return { terminal: true };
    // Replies to a linked person's message belong to the route that admitted
    // it, so a delayed delivery cannot cross a relink.
    const linked: ResponseContext = { kind: "installation", installationId: route.installationId, generation: route.generation };
    if (isManagedIMessagePairCommand(inbound.text)) return await this.pairingResponse(inbound, route.generation, true);
    const approval = openApproval(state, Date.now());
    if (approval) {
      const answer = inbound.media ? null : imessageApprovalAnswer(inbound.text);
      if (answer) {
        // The question stays open until the Kernel has the answer, so a retry still reads it as one.
        const text = await handleIMessageApprovalAnswer(this.ctx.storage, this.env.GATEWAY, { installationId: route.installationId }, {
          token: approval.token, actorId: inbound.actorId, surfaceId: inbound.surfaceId, interactionId: inbound.deliveryId, decision: answer,
        });
        await this.closeApproval(approval.token);
        return text === null ? { terminal: true } : platformResponse(inbound, `managed-approval:${inbound.deliveryId}`, text, linked);
      }
      // Anything else means the person moved on; a later number is ordinary conversation.
      await this.closeApproval(approval.token);
    }
    if (inbound.unsupportedContent) {
      return platformResponse(inbound, `managed-unsupported:${inbound.deliveryId}`, replies(state).unsupported, linked);
    }

    let transfer: AdapterMediaBundle | null = null;
    if (inbound.media) {
      transfer = await this.loadMedia(inbound.media, inbound.timestamp, route);
      if (!transfer) return platformResponse(inbound, `managed-media-unavailable:${inbound.deliveryId}`, replies(state).mediaUnavailable, linked);
    }
    const current = await this.requireState();
    if (
      this.retirement.retired(route)
      || current.activeRoute?.installationId !== route.installationId
      || current.activeRoute.generation !== route.generation
    ) {
      await cancelBinaryBody(transfer?.body, "iMessage message is no longer for this Ship");
      return { terminal: true };
    }

    const surface: AdapterSurface = { kind: "dm", id: inbound.surfaceId };
    const result = await callAdapterGateway(
      this.env.GATEWAY,
      { installationId: route.installationId },
      "adapter.inbound",
      {
        adapter: "imessage",
        accountId: MANAGED_IMESSAGE_ACCOUNT_ID,
        deliveryId: inbound.deliveryId,
        routeGeneration: route.generation,
        message: {
          messageId: inbound.messageId,
          surface,
          actor: { id: inbound.actorId, ...(current.actorHandle ? { handle: current.actorHandle } : undefined) },
          text: inbound.text,
          media: transfer?.media,
          replyToId: inbound.replyToId,
          timestamp: inbound.timestamp,
          wasMentioned: true,
        },
      },
      transfer?.body,
    );
    if (this.retirement.retired(route)) return { terminal: true };
    if (adapterInboundRequiresPairing(result)) return await this.pairingResponse(inbound, route.generation, false);
    const disposition = adapterInboundResultDisposition(result, {
      surface,
      providerMessageId: inbound.messageId,
      actorId: inbound.actorId,
    });
    // The person sees their message read once their Ship has it, before any run starts.
    if (disposition.terminal && !disposition.error) this.ctx.waitUntil(this.markRead(current, route));
    return {
      terminal: disposition.terminal,
      error: disposition.error,
      responses: disposition.responses?.map((response) => ({ ...response, context: linked })),
    };
  }

  /**
   * Tells someone writing by SMS that only iMessage reaches Ship, at most once in a while. Their
   * number could be forged, so nothing they send connects them or reaches anyone's Ship.
   */
  private async smsResponse(payload: Extract<InboundPayload, { kind: "sms" }>): Promise<InboundDeliveryDisposition<ResponseContext>> {
    if (!await this.takeHint()) return { terminal: true };
    const state = await this.requireState();
    return platformResponse(
      { deliveryId: payload.deliveryId, actorId: payload.source.actorId, surfaceId: payload.source.surfaceId },
      `managed-sms-only:${payload.deliveryId}`,
      smsOnlyReply(replyLanguage(state)),
      { kind: "platform" },
    );
  }

  /**
   * The message's file, or null when it is too large or gone. A CDN that fails for a while throws,
   * so the message is tried again and later ones keep their place, until it has failed too long.
   */
  private async loadMedia(source: IMessageInboundMediaSource, sentAt: number, route: AdapterPeerRoute): Promise<AdapterMediaBundle | null> {
    try {
      return await loadIMessageInboundMedia(source, (url, maxBytes) => downloadSendblueMedia(url, maxBytes, this.sendblueFetch(route)));
    } catch (error) {
      if (!(error instanceof SendblueApiError)) throw error;
      if (error.kind === "permanent" || Date.now() - sentAt > MEDIA_RETRY_LIMIT_MS) return null;
      throw error;
    }
  }

  /**
   * Tells a sender without a working link how to connect, or where they are connected when they
   * ask. An unlinked sender hears it at most once in a while; the line never answers every stray message.
   */
  private async pairingResponse(
    inbound: Answerable,
    routeGeneration: string | null,
    linked: boolean,
  ): Promise<InboundDeliveryDisposition<ResponseContext>> {
    const state = await this.requireState();
    if (!this.isCurrentPairingRoute(state, routeGeneration)) return { terminal: true };
    if (pairingInProgress(state)) {
      return platformResponse(
        inbound,
        `managed-pairing-in-progress:${state.pairing.claimId}:${inbound.deliveryId}`,
        replies(state).inProgress,
        { kind: "platform", claimId: state.pairing.claimId, routeGeneration },
      );
    }
    if (linked && state.activeRoute) {
      return platformResponse(
        inbound,
        `managed-linked:${inbound.deliveryId}`,
        replies(state).linked(shipHost(state.activeRoute.canonicalOrigin)),
        { kind: "platform", routeGeneration },
      );
    }
    if (!await this.takeHint()) return { terminal: true };
    const text = replies(state).unlinked(messengerSignupUrl(this.env.GSV_SIGNUP_URL, "imessage"));
    return platformResponse(inbound, `managed-unlinked:${inbound.deliveryId}`, text, { kind: "platform", routeGeneration });
  }

  /** Whether the line may tell this sender something on its own behalf now; it then stays quiet a while. */
  private async takeHint(): Promise<boolean> {
    const now = Date.now();
    return await this.ctx.storage.transaction(async (txn) => {
      const latest = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
      if (!latest || (latest.hintedAt !== undefined && now - latest.hintedAt < HINT_INTERVAL_MS)) return false;
      await txn.put(STATE_KEY, { ...latest, hintedAt: now } satisfies ManagedIMessagePeerState);
      return true;
    });
  }

  /**
   * Answers a message that carries a link code, or the sender's answer to whether to move to
   * the Ship whose link they sent. Null when the message is neither, or when a linked sender
   * mentions a code that is no live link: that message is ordinary conversation for their Ship.
   */
  private async linkResponse(
    inbound: ManagedIMessageInbound,
    routeGeneration: string | null,
  ): Promise<InboundDeliveryDisposition<ResponseContext> | null> {
    const context: ResponseContext = { kind: "platform", routeGeneration };
    const state = await this.requireState();
    const move = state.linkMove;
    // The delivery whose "Move it" is connecting still answers the question once it has expired.
    if (move && (move.answeredBy === inbound.deliveryId || answersMove(state, inbound.text))) {
      const answer = answersLinkMove(move, inbound.text) ? inbound.text : numberedMoveAnswer(state, inbound.text);
      const keep = keepsLink(answer);
      const answered = await this.ctx.storage.transaction(async (txn) => {
        const latest = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
        const open = latest?.linkMove;
        if (!latest || open?.claimId !== move.claimId) return false;
        // Another answer while a move connects changes nothing; the answering delivery's retry carries on.
        if (open.answeredBy !== undefined) return open.answeredBy === inbound.deliveryId;
        if (keep) {
          const { linkMove: _kept, ...rest } = latest;
          await txn.put(STATE_KEY, rest satisfies ManagedIMessagePeerState);
        } else {
          // The question stays open until the Kernel answers, so a retry after a failed call still reads as the answer.
          await txn.put(STATE_KEY, { ...latest, linkMove: { ...open, answeredBy: inbound.deliveryId } } satisfies ManagedIMessagePeerState);
        }
        return true;
      });
      if (!answered) return { terminal: true };
      if (keep) return platformResponse(inbound, `managed-link-kept:${inbound.deliveryId}`, replies(state).kept(move.current), context);
      const settled = await this.redeemLink(inbound, move, routeGeneration);
      await this.closeLinkMove(move.claimId);
      return settled;
    }
    const code = pairingLinkCode(inbound.text);
    if (!code) return null;
    const binding = await this.pairing(code).bind(state.surfaceId);
    if (!binding) {
      return routeGeneration && !isPairingLinkMessage(inbound.text)
        ? null
        : platformResponse(inbound, `managed-link-unavailable:${inbound.deliveryId}`, replies(state).unavailable, context);
    }
    const active = state.activeRoute;
    if (active && (active.installationId !== binding.installationId || active.localUid !== binding.localUid)) {
      // Moving to another Ship takes the person's answer, so a link someone else sent cannot move them quietly.
      const current = shipHost(active.canonicalOrigin);
      await this.updateState((latest) => ({
        ...latest,
        linkMove: { code, claimId: binding.claimId, expiresAt: binding.expiresAt, installationId: binding.installationId, current },
      }));
      return platformResponse(
        inbound,
        `managed-link-move:${binding.claimId}:${inbound.deliveryId}`,
        replies(state).move(current, shipHost(binding.canonicalOrigin)),
        context,
        [...replies(state).moveChoices],
      );
    }
    return await this.redeemLink(inbound, { ...binding, code }, routeGeneration);
  }

  /** Closes the question about moving to another Ship once the Kernel has answered it. */
  private async closeLinkMove(claimId: string): Promise<void> {
    await this.updateState((latest) => {
      if (latest.linkMove?.claimId !== claimId) return latest;
      const { linkMove: _closed, ...rest } = latest;
      return rest;
    });
  }

  private async closeApproval(token: string): Promise<void> {
    await this.updateState((latest) => {
      if (latest.approval?.token !== token) return latest;
      const { approval: _closed, ...rest } = latest;
      return rest;
    });
  }

  /**
   * Hands a code bound to this sender to the Kernel that minted it. The Kernel reads the pending
   * pairing back through the claim and connects this sender; its confirmation names the Ship.
   * A failed call throws, so the code's message is delivered again.
   */
  private async redeemLink(
    inbound: ManagedIMessageInbound,
    link: BoundLink,
    routeGeneration: string | null,
  ): Promise<InboundDeliveryDisposition<ResponseContext>> {
    const context: ResponseContext = { kind: "platform", routeGeneration };
    const pending = await this.ctx.storage.transaction(async (txn) => {
      const latest = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
      if (!latest) throw new Error("Managed iMessage peer is not initialized");
      if (latest.pairing?.claimId === link.claimId) return true;
      if (pairingInProgress(latest)) return false;
      await txn.put(STATE_KEY, {
        ...latest,
        pairing: { claimId: link.claimId, code: link.code, expiresAt: link.expiresAt, status: "pending" },
      } satisfies ManagedIMessagePeerState);
      return true;
    });
    const text = replies(await this.requireState());
    if (!pending) {
      return platformResponse(inbound, `managed-pairing-in-progress:${link.claimId}:${inbound.deliveryId}`, text.inProgress, context);
    }
    const result = await this.env.GATEWAY.redeemAdapterPairing({ installationId: link.installationId }, { code: link.code });
    if (result.paired) return { terminal: true };
    return platformResponse(
      inbound,
      `managed-link-refused:${link.claimId}:${inbound.deliveryId}`,
      result.reason === "unavailable" ? text.unavailable : text.refused(result.message),
      context,
    );
  }

  private async deliverMessage(
    message: AdapterOutboundMessage,
    context: ResponseContext,
    body?: BinaryBody,
    options: DeliveryOptions = {},
  ): Promise<AdapterSendResult> {
    const owner = context.kind === "installation" ? { installationId: context.installationId, generation: context.generation } : null;
    let release: () => void;
    try { release = this.retirement.start(owner); }
    catch (error) { await cancelBinaryBody(body, error); throw error; }
    try { return await this.deliverOwnedMessage(message, context, owner, body, options); }
    finally { release(); }
  }

  private async deliverOwnedMessage(
    message: AdapterOutboundMessage,
    context: ResponseContext,
    owner: AdapterDataScope,
    body: BinaryBody | undefined,
    options: DeliveryOptions,
  ): Promise<AdapterSendResult> {
    let state: ManagedIMessagePeerState;
    let refused: string | null;
    try {
      state = await this.requireState();
      // A response bound to a route that has since changed is dropped for good:
      // retrying it would never make it valid and would hold up later inbound.
      refused = ownsDestination(state, message.surface, message.actorId)
        ? this.deliveryContextIssue(state, context)
        : "iMessage destination does not match this peer";
    } catch (error) {
      await cancelBinaryBody(body, error);
      throw error;
    }
    if (refused) {
      await cancelBinaryBody(body, refused);
      return { ok: false, error: refused };
    }
    const media = message.media ?? [];
    if (!message.text.trim() && media.length === 0) {
      await cancelBinaryBody(body, "Managed iMessage requires text or media");
      return { ok: false, error: "Managed iMessage requires text or media" };
    }
    const limits = { maxBytes: SAFE_MATERIALIZED_MEDIA_TOTAL_BYTES, maxPartBytes: SAFE_MATERIALIZED_MEDIA_PART_BYTES };
    try {
      validateAdapterMediaBody(media, body, limits);
    } catch (error) {
      await cancelBinaryBody(body, error);
      return { ok: false, error: error instanceof Error ? error.message : "iMessage media body is invalid" };
    }
    let mediaBytes: Array<Uint8Array | undefined>;
    try {
      mediaBytes = await readAdapterMediaBody(media, body, { signal: owner ? this.retirement.signal(owner) : undefined, ...limits });
    } catch (error) {
      return { ok: false, error: "Could not read iMessage media body", retryable: true, diagnostics: exceptionDiagnostics(error) };
    }

    let claim;
    try {
      const fingerprint = await fingerprintOutboundDelivery(message, mediaBytes);
      claim = await this.deliveries.claim(message.deliveryId, fingerprint, owner);
    } catch (error) {
      return { ok: false, error: "iMessage delivery ledger unavailable", retryable: true, diagnostics: exceptionDiagnostics(error) };
    }
    if (!claim.claimed) return claim.result;
    const { attemptId, progress } = claim;

    const fail = async (kind: DeliveryFailureKind, error: string, cause?: unknown, reason?: AdapterDeliveryRefusal): Promise<AdapterSendResult> => {
      const diagnostics = exceptionDiagnostics(cause ?? error);
      if (kind === "retryable") {
        await this.deliveries.releaseRetryable(message.deliveryId, attemptId);
        return { ok: false, error, retryable: true, diagnostics };
      }
      if (kind === "ambiguous") {
        try {
          await this.deliveries.failAmbiguous(message.deliveryId, attemptId, error, diagnostics);
        } catch {
          // The durable attempting receipt already prevents replay if this write fails.
        }
        return { ok: false, error, ambiguous: true, diagnostics };
      }
      await this.deliveries.failPermanent(message.deliveryId, attemptId, error, diagnostics, reason);
      return { ok: false, error, diagnostics, ...(reason === undefined ? undefined : { reason }) };
    };

    let sent = progress.sent;
    let messageId = progress.messageId;
    const messageIds = [...progress.messageIds ?? []];
    // Between asking Sendblue to send a message and recording its answer.
    let asked = false;
    try {
      state = await this.requireState();
      const issue = this.deliveryContextIssue(state, context);
      if (issue) return await fail("permanent", issue);
      // An attachment only Ship's link reaches goes as its address; the rest are uploaded and sent.
      const attached = media.flatMap((item, index) => mediaBytes[index] ? [{ item, bytes: mediaBytes[index]! }] : []);
      const linked = media.flatMap((item, index) => !mediaBytes[index] && item.url ? [`${item.filename ?? "Attachment"}: ${item.url}`] : []);
      if (attached.length + linked.length < media.length) return await fail("permanent", "iMessage attachment has no content");
      const parts = composeIMessageParts({
        text: [message.text, ...linked].filter((line) => line.trim()).join("\n"),
        media: attached.length,
        paragraphs: options.paragraphs !== false,
      });
      // Quote the message answered only when newer ones came since, so the reply says which it answers.
      const quote = message.replyToId && message.replyToId !== state.lastInboundMessageId ? message.replyToId : undefined;
      const credentials = this.credentials();
      const fetcher = this.sendblueFetch(owner, context);
      for (; sent < parts.length; sent += 1) {
        const part = parts[sent]!;
        const request: SendblueMessage = "content" in part
          ? { content: part.content, ...(sent === 0 && quote ? { replyTo: quote } : undefined) }
          : { mediaUrl: await uploadSendblueFile(credentials, { bytes: attached[part.media]!.bytes, filename: uploadFilename(attached[part.media]!.item), mimeType: attached[part.media]!.item.mimeType }, fetcher) };
        asked = true;
        const accepted = await this.send(credentials, state.surfaceId, request, `${owner?.installationId ?? "platform"}\n${message.deliveryId}\n${sent}`, fetcher);
        if (accepted.messageHandle) messageIds.push(accepted.messageHandle);
        messageId ??= messageIds[0];
        await this.deliveries.recordProgress(message.deliveryId, attemptId, { sent: sent + 1, messageId, messageIds });
        asked = false;
      }
      await this.deliveries.succeed(message.deliveryId, attemptId, messageId, messageIds);
      return {
        ok: true,
        ...(messageId === undefined ? undefined : { messageId }),
        ...(messageIds.length > 1 ? { messageIds: messageIds.slice(0, MAX_DELIVERY_MESSAGE_IDS) } : undefined),
      };
    } catch (error) {
      if (!(error instanceof SendblueApiError)) return await fail(sent > progress.sent || asked ? "ambiguous" : "retryable", "iMessage delivery failed", error);
      return await fail(error.kind, error.message, error, error.reason);
    }
  }

  /**
   * Sends one message. A quote Sendblue refuses, as on a line without inline replies, was refused
   * before anything went out, so the same words go again without it.
   */
  private async send(credentials: SendblueCredentials, number: string, request: SendblueMessage, place: string, fetcher: SendblueFetch) {
    try {
      return await sendSendblueMessage(credentials, number, request, await idempotencyKey(place), fetcher);
    } catch (error) {
      if (!request.replyTo || !(error instanceof SendblueApiError) || error.kind !== "permanent" || error.status !== 400 || error.errorKey) throw error;
      const { replyTo: _quote, ...plain } = request;
      return await sendSendblueMessage(credentials, number, plain, await idempotencyKey(`${place}\nunquoted`), fetcher);
    }
  }

  /** Typing dots in the person's chat; best effort, and never in a chat iMessage doesn't carry. */
  private async setTypingIndicator(state: ManagedIMessagePeerState, typing: "start" | "stop", owner: AdapterDataOwner): Promise<void> {
    try {
      await sendSendblueTyping(this.credentials(), state.surfaceId, typing, this.sendblueFetch(owner));
    } catch (error) {
      console.warn(JSON.stringify({ component: "managed_imessage", event: "typing_failed", state: typing, diagnostics: exceptionDiagnostics(error) }));
    }
  }

  private async markRead(state: ManagedIMessagePeerState, route: AdapterPeerRoute): Promise<void> {
    const owner = { installationId: route.installationId, generation: route.generation };
    let release: () => void;
    try { release = this.retirement.start(owner); } catch { return; }
    try {
      await markSendblueRead(this.credentials(), state.surfaceId, this.sendblueFetch(owner));
    } catch (error) {
      console.warn(JSON.stringify({ component: "managed_imessage", event: "read_receipt_failed", diagnostics: exceptionDiagnostics(error) }));
    } finally { release(); }
  }

  /**
   * Keeps 👀 on at most one message. Moves run one at a time, so a stop never overtakes the start
   * it clears. Tapbacks are best effort and never block delivery.
   */
  private moveWorkingReaction(target: string | undefined, runId: string | undefined, owner: AdapterDataScope): Promise<void> {
    const move = this.workingReaction.then(async () => {
      const state = await this.requireState();
      // A run's move applies only while its route is still active: a relink or disconnect may
      // have cleared 👀 while this move waited. The platform-scope cleanup after a route change
      // clears only a 👀 placed under another route; the new route's run may already own it.
      if (owner ? !sameAdapterDataOwner(owner, state.activeRoute)
        : state.activeRoute && sameAdapterDataOwner(state.workingReactionRoute, state.activeRoute)) return;
      const current = state.workingReactionMessageId;
      // A superseded run's stop can arrive after its successor started; it must not clear the successor's 👀.
      if (!target && runId && state.workingReactionRunId && state.workingReactionRunId !== runId) return;
      const react = async (messageHandle: string, reaction: string): Promise<ReactionOutcome> => {
        try {
          await sendSendblueReaction(this.credentials(), messageHandle, reaction, this.sendblueFetch(owner));
          return "applied";
        } catch (error) {
          const outcome = !(error instanceof SendblueApiError) ? "failed"
            : error.kind === "ambiguous" ? "ambiguous"
              : error.kind === "retryable" ? "throttled" : "failed";
          console.warn(JSON.stringify({
            component: "managed_imessage",
            event: "reaction_delivery_failed",
            action: reaction.startsWith("-") ? "remove" : "add",
            outcome,
            diagnostics: exceptionDiagnostics(error),
          }));
          return outcome;
        }
      };
      let next = current;
      if (target && current === target && runId !== state.workingReactionRunId) {
        // A new run on the message still recorded: an earlier removal with an unknown outcome
        // may have taken its 👀 off. Sending the same tapback again is harmless.
        await react(target, WORKING_TAPBACK);
      } else if (current !== target) {
        // A removal with an unknown outcome or a rate limit keeps its message recorded, so the next
        // start or stop retries it. One Sendblue refused is forgotten: retrying it would block every later 👀.
        const removal = current ? await react(current, `-${WORKING_TAPBACK}`) : "applied";
        const cleared = removal === "applied" || removal === "failed";
        // Sendblue may have applied an addition whose outcome is unknown; removing an absent 👀 is harmless.
        if (cleared) {
          const addition = target ? await react(target, WORKING_TAPBACK) : "failed";
          next = addition === "applied" || addition === "ambiguous" ? target : undefined;
        }
      }
      const nextRunId = target ? runId : undefined;
      const nextRoute = target && owner
        ? { installationId: owner.installationId, generation: owner.generation }
        : next ? state.workingReactionRoute : undefined;
      try {
        await this.updateState((latest) => ({
          ...latest, workingReactionMessageId: next, workingReactionRunId: nextRunId, workingReactionRoute: nextRoute,
        }));
      } catch (error) {
        // Without its record no stop could find a 👀 just added, so take it back off.
        // A removal that went unrecorded is retried later, which is harmless.
        if (next && next !== current) await react(next, `-${WORKING_TAPBACK}`);
        throw error;
      }
    });
    this.workingReaction = move.catch((error) => {
      console.warn(JSON.stringify({ component: "managed_imessage", event: "reaction_record_failed", diagnostics: exceptionDiagnostics(error) }));
    });
    return this.workingReaction;
  }

  /** A run on the previous route can no longer stop its 👀: its stop is refused as stale, so the platform clears it. */
  private async clearWorkingReactionAfterRouteChange(): Promise<void> {
    await this.moveWorkingReaction(undefined, undefined, null);
  }

  /** Why this delivery may no longer go out on its captured route or pairing, or null when it may. */
  private deliveryContextIssue(state: ManagedIMessagePeerState, context: ResponseContext): string | null {
    if (context.kind === "installation") {
      this.retirement.requireLive(context);
      return state.activeRoute?.installationId !== context.installationId || state.activeRoute.generation !== context.generation
        ? "iMessage route changed before delivery"
        : null;
    }
    if (context.claimId && state.pairing?.claimId !== context.claimId) return "iMessage pairing changed before delivery";
    if (context.routeGeneration !== undefined && !this.isCurrentPairingRoute(state, context.routeGeneration)) {
      return "iMessage route changed before delivery";
    }
    return null;
  }

  private isCurrentPairingRoute(state: ManagedIMessagePeerState, generation: string | null): boolean {
    return (state.activeRoute?.generation ?? null) === generation
      && (!state.activeRoute || !this.retirement.retired(state.activeRoute));
  }

  private async requireState(): Promise<ManagedIMessagePeerState> {
    const state = await this.ctx.storage.get<ManagedIMessagePeerState>(STATE_KEY);
    if (!state) throw new Error("Managed iMessage peer is not initialized");
    return state;
  }

  /** Changes the state of a peer that has one; null for a person this line never heard from. */
  private async updateState(change: (state: ManagedIMessagePeerState) => ManagedIMessagePeerState): Promise<ManagedIMessagePeerState | null> {
    return await this.ctx.storage.transaction(async (txn) => {
      const state = await txn.get<ManagedIMessagePeerState>(STATE_KEY);
      if (!state) return null;
      const next = change(state);
      if (next !== state) await txn.put(STATE_KEY, next);
      return next;
    });
  }

  private pairing(code: string): ManagedPairingStub {
    const id = this.env.MANAGED_IMESSAGE_PAIRING.idFromName(`pair:${code}`);
    return typedStub<ManagedPairingStub, DurableObjectStub<undefined>>(this.env.MANAGED_IMESSAGE_PAIRING.get(id));
  }

  private credentials(): SendblueCredentials {
    const keyId = this.env.SENDBLUE_API_KEY_ID?.trim();
    const secretKey = this.env.SENDBLUE_API_SECRET_KEY?.trim();
    const fromNumber = sendblueFromNumber(this.env);
    if (!keyId || !secretKey || !fromNumber) throw new Error("Managed iMessage is not configured");
    return { keyId, secretKey, fromNumber };
  }

  /** Calls Sendblue only while the captured route still holds, and stops when its space is retired. */
  private sendblueFetch(
    owner: AdapterDataScope = null,
    context: ResponseContext = owner ? { kind: "installation", installationId: owner.installationId, generation: owner.generation } : { kind: "platform" },
  ): SendblueFetch {
    return async (input, init) => {
      let state: ManagedIMessagePeerState;
      try {
        state = await this.requireState();
      } catch (error) {
        throw new SendblueApiError("iMessage delivery route is unavailable", "retryable", undefined, undefined, undefined, { cause: error });
      }
      let issue: string | null;
      try {
        this.retirement.requireLive(owner);
        issue = this.deliveryContextIssue(state, context);
      } catch {
        issue = "iMessage route changed before delivery";
      }
      if (issue) throw new SendblueApiError(issue, "permanent");
      const signal = owner ? this.retirement.signal(owner) : undefined;
      const request = { ...init, signal: signal && init?.signal ? AbortSignal.any([signal, init.signal]) : signal ?? init?.signal };
      return this.env.SENDBLUE_API ? await this.env.SENDBLUE_API.fetch(input, request) : await fetch(input, request);
    };
  }
}

/** Whether a chat is this person's own; Ship offers no group chats on iMessage. */
function ownsDestination(state: ManagedIMessagePeerState, surface: AdapterSurface, actorId: string | undefined): boolean {
  return actorId === state.actorId && surface.kind === "dm" && surface.id === state.surfaceId;
}

/**
 * The move question's answers come as a numbered list, so "1" or "2" answers it as well as the
 * words. The list is in the sender's reply language, which their number decides.
 */
function numberedMoveAnswer(state: ManagedIMessagePeerState, text: string): string {
  const choices = replies(state).moveChoices;
  const taken = messageChoiceTaken(text, choices);
  return taken === null ? text : choices[taken - 1]!;
}

/** Whether a message answers the open move question, by its words or its number. */
function answersMove(state: ManagedIMessagePeerState, text: string): boolean {
  return answersLinkMove(state.linkMove, text) || answersLinkMove(state.linkMove, numberedMoveAnswer(state, text));
}

/**
 * One key per message of a delivery, from its space, the delivery and the message's place in it, so
 * a send tried again after a definite refusal is the same request to Sendblue. A send whose outcome
 * is unknown is never repeated, whatever Sendblue would make of its key.
 */
async function idempotencyKey(place: string): Promise<string> {
  const hex = await digest(`send\n${place}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function typedStub<T, V = T>(value: V): T {
  // SAFETY: The Durable Object namespace binding owns the declared RPC contract.
  return value as T & V;
}

function platformResponse(
  inbound: Answerable,
  deliveryId: string,
  text: string,
  context: ResponseContext,
  choices?: string[],
): InboundDeliveryDisposition<ResponseContext> {
  const message: AdapterOutboundMessage = {
    deliveryId,
    surface: { kind: "dm", id: inbound.surfaceId },
    actorId: inbound.actorId,
    // Without buttons, choices are a numbered list the person answers by number or words.
    text: choices ? messageChoicesText(text, choices) : text,
  };
  if (inbound.messageId) message.replyToId = inbound.messageId;
  return { terminal: true, responses: [{ message, context }] };
}

/** A pairing the Kernel is connecting right now; another code waits until it ends or expires. */
function pairingInProgress(state: ManagedIMessagePeerState): state is ManagedIMessagePeerState & { pairing: NonNullable<ManagedIMessagePeerState["pairing"]> } {
  return Boolean(state.pairing
    && (state.pairing.status === "prepared" || state.pairing.status === "active")
    && state.pairing.expiresAt > Date.now());
}

function routeWithOrigin(route: AdapterPairingRoute, canonicalOrigin: string): AdapterPeerRoute {
  return { ...parseRoute(route), canonicalOrigin: requireCanonicalOrigin(canonicalOrigin), linkedAt: Date.now() };
}

function parseRoute(value: AdapterPairingRoute): AdapterPairingRoute {
  return {
    installationId: requireOpaque(value?.installationId, "installationId"),
    localUid: requireLocalUid(value?.localUid),
    generation: requireOpaque(value?.generation, "generation"),
  };
}

function requireOpaque(value: string, field: string): string {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._:-]{0,190}[A-Za-z0-9])?$/.test(value)) throw new Error(`${field} is invalid`);
  return value;
}

function requireLocalUid(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) throw new Error("localUid is invalid");
  return value;
}

function requireCanonicalOrigin(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash
    || url.origin !== value.replace(/\/$/, "")
  ) {
    throw new Error("canonicalOrigin must be an HTTPS origin");
  }
  return url.origin;
}

/** Sender replies follow the country of the person's number; an Apple Account email gets English. */
function replyLanguage(state: ManagedIMessagePeerState) {
  return replyLanguageFromPhoneNumber(handleDigits(state.actorId) || "0");
}

/** The platform's own replies, in the language the person's number suggests. */
function replies(state: ManagedIMessagePeerState): PlatformReplies {
  return platformReplies("iMessage", replyLanguage(state));
}

