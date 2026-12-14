import {
  activateAdapterPairing, disconnectAdapterPeer, finalizeAdapterPairing, prepareAdapterPairing,
  type AdapterPeerPairing, type AdapterPeerRoute, type AdapterPairingTransition,
} from "../../shared/src/pairing-route";
import type { AdapterDataOwner } from "../../shared/src/retirement";
import type { AdapterPairingCandidate, AdapterPairingPreparation, AdapterPairingRoute } from "./types";
import type { IMessageEventSource } from "./sendblue-webhook";

export const MANAGED_IMESSAGE_ACCOUNT_ID = "managed";

export type ManagedIMessageLinkMove = {
  code: string;
  claimId: string;
  expiresAt: number;
  installationId: string;
  /** The host of the Ship this sender talks to now, as the question named it. */
  current: string;
  /** The delivery whose "Move it" is connecting the sender; the question stays open until the Kernel answers it. */
  answeredBy?: string;
};

/** An approval Ship asked for on this route, which the person's next answer settles. */
export type ManagedIMessageOpenApproval = { token: string; generation: string; expiresAt: number };

export type ManagedIMessagePeerState = {
  version: 1;
  /** The person's iMessage handle: a number in E.164, or an Apple Account email. */
  actorId: string;
  /** A one-to-one chat is addressed by the person's own handle. */
  surfaceId: string;
  /** The handle with most of it hidden, as Settings shows the account. */
  actorHandle?: string;
  /** When the person last wrote by iMessage. */
  lastInboundAt?: number;
  /** The person's latest message; a reply to it needs no quote to say what it answers. */
  lastInboundMessageId?: string;
  /** The message carrying Ship's 👀 tapback while Ship works on it. */
  workingReactionMessageId?: string;
  /** The Ship run that owns the 👀; a stop from any other run leaves it in place. */
  workingReactionRunId?: string;
  /** The route whose run placed the 👀; a route change clears only another route's. */
  workingReactionRoute?: AdapterDataOwner;
  approval?: ManagedIMessageOpenApproval;
  activeRoute?: AdapterPeerRoute;
  pairing?: AdapterPeerPairing;
  /** A link from another Ship that this linked sender sent, waiting for them to move or keep. */
  linkMove?: ManagedIMessageLinkMove;
  /** When the platform last told this sender how to connect, or that only iMessage reaches Ship. */
  hintedAt?: number;
  lastDisconnect?: { operationId: string; route: AdapterPeerRoute };
};

/** Records that the person wrote; the newest message stays the latest whatever order they arrive in. */
export function observeIMessageEvent(
  state: ManagedIMessagePeerState | undefined,
  source: IMessageEventSource,
  messageId: string | undefined,
  now: number,
): ManagedIMessagePeerState {
  if (state && state.actorId !== source.actorId) throw new Error("Managed iMessage peer identity mismatch");
  const next: ManagedIMessagePeerState = state
    ? { ...state }
    : { version: 1, actorId: source.actorId, surfaceId: source.actorId, actorHandle: maskIMessageHandle(source.actorId) };
  const at = Math.min(source.timestamp, now);
  if (messageId && at >= (state?.lastInboundAt ?? 0)) next.lastInboundMessageId = messageId;
  next.lastInboundAt = Math.max(at, state?.lastInboundAt ?? 0);
  return next;
}

/** A number with its middle hidden, or an email with its name hidden. */
export function maskIMessageHandle(handle: string): string {
  if (handle.startsWith("+")) {
    const digits = handle.slice(1);
    return `+${digits.slice(0, 2)}${"•".repeat(Math.max(0, digits.length - 4))}${digits.slice(-2)}`;
  }
  const [name = "", domain = ""] = handle.split("@");
  return `${name.slice(0, 1)}•••@${domain}`;
}

/** The approval a message may still answer, or null once it is settled, replaced or expired. */
export function openApproval(state: ManagedIMessagePeerState, now: number): ManagedIMessageOpenApproval | null {
  const approval = state.approval;
  return approval && approval.expiresAt > now && approval.generation === state.activeRoute?.generation ? approval : null;
}

export function pairingCandidate(state: ManagedIMessagePeerState, expiresAt: number): AdapterPairingCandidate {
  return {
    accountId: MANAGED_IMESSAGE_ACCOUNT_ID,
    actorId: state.actorId,
    surfaceId: state.surfaceId,
    actorHandle: state.actorHandle,
    expiresAt,
    linked: Boolean(state.activeRoute),
  };
}

type PairingTransition = { state: ManagedIMessagePeerState; preparation: AdapterPairingPreparation };

export function prepareManagedIMessagePairing(state: ManagedIMessagePeerState, input: AdapterPairingTransition & { now: number }): PairingTransition {
  const next = prepareAdapterPairing(state, input, "iMessage");
  return { state: next.state, preparation: preparation(next.state, next.pairing) };
}

export function activateManagedIMessagePairing(state: ManagedIMessagePeerState, input: AdapterPairingTransition): PairingTransition {
  const next = activateAdapterPairing(state, input);
  return { state: next.state, preparation: preparation(next.state, next.pairing) };
}

export function finalizeManagedIMessagePairing(state: ManagedIMessagePeerState, input: AdapterPairingTransition): PairingTransition & { changed: boolean } {
  const next = finalizeAdapterPairing(state, input);
  return { state: next.state, preparation: preparation(next.state, next.pairing), changed: next.changed };
}

export function disconnectManagedIMessagePeer(state: ManagedIMessagePeerState, input: { operationId: string; route: AdapterPairingRoute }) {
  return disconnectAdapterPeer(state, input, "Managed iMessage");
}

function preparation(state: ManagedIMessagePeerState, pairing: AdapterPeerPairing): AdapterPairingPreparation {
  if (!pairing.preparedRoute) throw new Error("Pairing route is unavailable");
  return {
    candidate: pairingCandidate(state, pairing.expiresAt),
    route: pairing.preparedRoute,
    previousRoute: pairing.previousRoute,
  };
}
