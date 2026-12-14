import { exceptionDiagnostics } from "../../../../packages/gsv/src/diagnostics.js";
import { WorkerEntrypoint } from "cloudflare:workers";
import type {
  AdapterInstallationContext,
  AdapterPairingActivateInput,
  AdapterPairingCandidate,
  AdapterPairingDisconnectInput,
  AdapterPairingDisconnectResult,
  AdapterPairingFinalizeInput,
  AdapterPairingInfo,
  AdapterPairingLink,
  AdapterPairingLinkInput,
  AdapterPairingPreparation,
  AdapterPairingPrepareInput,
} from "../../../../packages/gsv/src/protocol/adapters.js";
import type { AdapterPairingLinkOffer } from "../../shared/src/pairing-claim";
import { pairingLinkMessage, parsePairingLinkInput } from "../../shared/src/pairing-link";
import type { AdapterService, AdapterServiceDescriptor } from "../../../../packages/gsv/src/services/adapters.js";
import { handleAdapterFrame } from "../../shared/src/adapter-frame";
import { cancelBinaryBody } from "../../shared/src/media-body";
import { parseAdapterInstallationContext } from "../../shared/src/installation";
import type {
  AdapterAccountStatus,
  AdapterActivity,
  AdapterOutboundMessage,
  AdapterDeliveryContext,
  AdapterSendResult,
  AdapterSurface,
  BinaryBody,
  GatewayRequestFrame,
  GatewayResponseFrame,
} from "./types";
import { imessageChatUrl, isIMessageHandle, managedIMessageConfigured, sendblueFromNumber } from "./managed-config";
import { handleManagedIMessageRequest } from "./managed-http";
import type { ManagedIMessagePeerEnv } from "./managed-peer";
import { MANAGED_IMESSAGE_ACCOUNT_ID } from "./managed-peer-state";

export { ManagedIMessagePairing } from "./managed-pairing";
export { ManagedIMessagePeer } from "./managed-peer";
export { IMessageInstallation, IMessageLifecycleEntrypoint } from "./lifecycle";

type ManagedIMessagePeerStub = {
  sendMessage(
    installationId: string,
    message: AdapterOutboundMessage,
    body?: BinaryBody,
    context?: AdapterDeliveryContext,
  ): Promise<AdapterSendResult>;
  setWorking(
    installationId: string,
    surface: AdapterSurface,
    actorId: string,
    routeGeneration: string,
    active: boolean,
    runId: string,
    messageId?: string,
  ): Promise<{ accepted: boolean }>;
  setTyping(installationId: string, surface: AdapterSurface, actorId: string, routeGeneration: string): Promise<{ accepted: boolean }>;
  disconnect(input: AdapterPairingDisconnectInput): Promise<AdapterPairingDisconnectResult>;
};

type ManagedIMessagePairingStub = {
  offer(input: { claimId: string; expiresAt: number; link: AdapterPairingLinkOffer }): Promise<void>;
  inspect(): Promise<AdapterPairingCandidate>;
  prepare(input: AdapterPairingPrepareInput): Promise<AdapterPairingPreparation>;
  activate(input: AdapterPairingActivateInput): Promise<AdapterPairingPreparation>;
  finalize(input: AdapterPairingFinalizeInput): Promise<AdapterPairingPreparation>;
};

export class ManagedIMessageChannel extends WorkerEntrypoint<ManagedIMessagePeerEnv> implements AdapterService {
  readonly adapterId = "imessage";

  async adapterDescribe(): Promise<AdapterServiceDescriptor> {
    return {
      version: 1,
      id: this.adapterId,
      displayName: "iMessage",
      capabilities: {
        connect: false,
        disconnect: false,
        send: true,
        status: true,
        activity: true,
        pairing: true,
        pairingLinks: true,
        surfaces: ["dm"],
        media: {
          inbound: ["image", "audio", "video", "document"],
          outbound: ["image", "audio", "video", "document"],
        },
      },
    };
  }

  /**
   * iMessage has no buttons, so the shared frame writes choices as a numbered list the person
   * answers by number or words, and an action as a line with its address.
   */
  async adapterFrame(
    installation: AdapterInstallationContext,
    context: AdapterDeliveryContext,
    frame: GatewayRequestFrame,
  ): Promise<GatewayResponseFrame> {
    const parsed = parseAdapterInstallationContext(installation);
    const { surface, actorId } = context;
    if (context.accountId !== MANAGED_IMESSAGE_ACCOUNT_ID || !actorId || surface.kind !== "dm" || surface.id !== actorId) {
      await cancelBinaryBody(frame.body, "Managed iMessage frame destination is invalid");
      throw new Error("Managed iMessage frame destination is invalid");
    }
    const peer = this.peer(actorId);
    return await handleAdapterFrame(this.adapterId, context, frame, {
      send: async (delivery, requestBody) => await peer.sendMessage(parsed.installationId, delivery.message, requestBody, context),
    });
  }

  async adapterStatus(installation: AdapterInstallationContext, accountId?: string): Promise<AdapterAccountStatus[]> {
    parseAdapterInstallationContext(installation);
    if (accountId && accountId !== MANAGED_IMESSAGE_ACCOUNT_ID) return [];
    const configured = managedIMessageConfigured(this.env);
    return [{
      accountId: MANAGED_IMESSAGE_ACCOUNT_ID,
      connected: configured,
      authenticated: false,
      mode: "managed-shared",
      error: configured ? undefined : "Managed iMessage is not configured",
    }];
  }

  async adapterSetActivity(
    installation: AdapterInstallationContext,
    accountId: string,
    surface: AdapterSurface,
    activity: AdapterActivity,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      const parsed = parseAdapterInstallationContext(installation);
      if (accountId !== MANAGED_IMESSAGE_ACCOUNT_ID) throw new Error("Managed iMessage account ID is invalid");
      if (surface.kind !== "dm") throw new Error("Managed iMessage supports direct messages only");
      // Typing ends when the reply arrives or the run stops, so only its start goes to Sendblue.
      if (activity.kind !== "working" && !(activity.kind === "typing" && activity.active)) return { ok: true };
      const routeGeneration = activity.routeGeneration?.trim();
      if (!routeGeneration) throw new Error("Managed iMessage route generation is required");
      const peer = this.peer(surface.id);
      const result = activity.kind === "working"
        ? await peer.setWorking(parsed.installationId, surface, surface.id, routeGeneration, activity.active, activity.runId, activity.messageId)
        : await peer.setTyping(parsed.installationId, surface, surface.id, routeGeneration);
      if (!result.accepted) throw new Error("iMessage route changed before activity delivery");
      return { ok: true };
    } catch (error) {
      console.warn(JSON.stringify({ component: "managed_imessage", event: "activity_failed", diagnostics: exceptionDiagnostics(error) }));
      return { ok: false, error: "Managed iMessage activity failed" };
    }
  }

  /** The address opens Messages on the line; a person connects from a link they make. */
  async adapterPairingInfo(installation: AdapterInstallationContext): Promise<AdapterPairingInfo> {
    parseAdapterInstallationContext(installation);
    return {
      accountId: MANAGED_IMESSAGE_ACCOUNT_ID,
      configured: managedIMessageConfigured(this.env),
      installUrl: imessageChatUrl(sendblueFromNumber(this.env)),
      instructions: "Make a link in Settings → Messengers → iMessage on an iPhone, iPad or Mac, and send the message it opens in Messages.",
    };
  }

  /** Holds the Kernel's code and answers with a Messages link whose prefilled message carries it. */
  async adapterPairingLink(installation: AdapterInstallationContext, input: AdapterPairingLinkInput): Promise<AdapterPairingLink> {
    const parsed = parseAdapterInstallationContext(installation);
    const { code, expiresAt, link } = parsePairingLinkInput(parsed.installationId, input);
    const url = managedIMessageConfigured(this.env) ? imessageChatUrl(sendblueFromNumber(this.env), pairingLinkMessage(code)) : undefined;
    if (!url) throw new Error("Managed iMessage is not configured");
    await this.pairing(code).offer({ claimId: crypto.randomUUID(), expiresAt, link });
    return { url };
  }

  async adapterPairingInspect(installation: AdapterInstallationContext, code: string): Promise<AdapterPairingCandidate> {
    parseAdapterInstallationContext(installation);
    return await this.pairing(code).inspect();
  }

  async adapterPairingPrepare(installation: AdapterInstallationContext, input: AdapterPairingPrepareInput): Promise<AdapterPairingPreparation> {
    requireCaller(installation, input.installationId);
    return await this.pairing(input.code).prepare(input);
  }

  async adapterPairingActivate(installation: AdapterInstallationContext, input: AdapterPairingActivateInput): Promise<AdapterPairingPreparation> {
    requireCaller(installation, input.route.installationId);
    return await this.pairing(input.code).activate(input);
  }

  async adapterPairingFinalize(installation: AdapterInstallationContext, input: AdapterPairingFinalizeInput): Promise<AdapterPairingPreparation> {
    requireCaller(installation, input.route.installationId);
    return await this.pairing(input.code).finalize(input);
  }

  async adapterPairingDisconnect(installation: AdapterInstallationContext, input: AdapterPairingDisconnectInput): Promise<AdapterPairingDisconnectResult> {
    requireCaller(installation, input.installationId);
    if (input.accountId !== MANAGED_IMESSAGE_ACCOUNT_ID) throw new Error("Managed iMessage account ID is invalid");
    return await this.peer(input.surfaceId).disconnect(input);
  }

  private peer(actorId: string): ManagedIMessagePeerStub {
    if (!isIMessageHandle(actorId)) throw new Error("Managed iMessage actor ID is invalid");
    return typedStub(this.env.MANAGED_IMESSAGE_PEER.getByName(`managed:${actorId}`));
  }

  private pairing(code: string): ManagedIMessagePairingStub {
    const normalized = code.trim().toUpperCase().replace(/[\s-]+/g, "");
    if (!/^[A-HJ-NP-Z2-9]{12}$/.test(normalized)) throw new Error("Pairing code is invalid");
    return typedStub(this.env.MANAGED_IMESSAGE_PAIRING.getByName(`pair:${normalized}`));
  }
}

export default {
  async fetch(request: Request, env: ManagedIMessagePeerEnv): Promise<Response> {
    return await handleManagedIMessageRequest(request, env);
  },
} satisfies ExportedHandler<ManagedIMessagePeerEnv>;

function requireCaller(installation: AdapterInstallationContext, installationId: string): void {
  if (parseAdapterInstallationContext(installation).installationId !== installationId) {
    throw new Error("Pairing installation does not match the caller");
  }
}

function typedStub<T, V>(value: V): T {
  // SAFETY: The Durable Object namespace binding owns the declared RPC contract.
  return value as T & V;
}
