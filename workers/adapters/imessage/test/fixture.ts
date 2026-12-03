import * as deployedAdapter from "../src/managed";
import { createExecutionContext, env, runInDurableObject, SELF } from "cloudflare:test";
import { expect, vi } from "vitest";
import type { AdapterDeliveryContext, AdapterSurface, BinaryBody, GatewayRequestFrame } from "../src/types";
import type { AdapterSendAction } from "../../../../packages/gsv/src/protocol/adapters.js";
import type { JsonObject, JsonValue } from "../../../../packages/gsv/src/protocol/json.js";
import type { ManagedIMessagePeer, ManagedIMessagePeerEnv } from "../src/managed-peer";
import type { ManagedIMessagePeerState } from "../src/managed-peer-state";
import type { IMessageLifecycleEntrypoint } from "../src/lifecycle";
import type { AdapterPairingRoute } from "../src/types";

export const WEBHOOK_SECRET = "test-webhook-secret-0123456789abcdef";
export const LINE = "+13055550100";
export const INSTALLATION = "installation_test";
export const STATE_KEY = "managed_imessage_peer:v1:state";
export const ORIGIN = "https://test.gsv.space";

// SAFETY: the fixture declares these concrete Worker and namespace bindings.
const bindings = env as ManagedIMessagePeerEnv & { SENDBLUE_API: Fetcher; LIFECYCLE: Service<IMessageLifecycleEntrypoint> };
export { bindings };

export type SendblueCall = { endpoint: string; idempotencyKey?: string | null; body: JsonObject };
export type Accepted = { number: string; content?: string; mediaUrl?: string; replyTo?: string; messageHandle: string; idempotencyKey?: string | null };
export type GatewayCall = {
  installation?: { installationId?: string };
  linkedContext?: { actorId?: string; interactionId?: string };
  call?: string;
  args?: {
    deliveryId?: string;
    message?: {
      messageId?: string; text?: string; replyToId?: string; wasMentioned?: boolean;
      surface?: { kind: string; id: string; name?: string };
      actor?: { id?: string; name?: string; handle?: string };
      media?: Array<{ type: string; mimeType: string; filename?: string; size?: number }>;
    };
    requestId?: string; decision?: string; remember?: boolean;
  };
  input?: { code?: string };
  bodyBytes?: number[];
};
type Plan = { endpoint: string; number?: string; status: number; body?: JsonObject; accept?: boolean; quotes?: false };

/** A number no other test has used, in the country whose calling code `prefix` starts. */
export function person(prefix = "1415"): string {
  const digits = Array.from(crypto.getRandomValues(new Uint8Array(7)), (byte) => String(byte % 10)).join("");
  return `+${prefix}${digits}`;
}

export type Payload = JsonObject & { message_handle: string; from_number: string };

/** One message as Sendblue posts it, by iMessage to the line unless `fields` say otherwise. */
export function message(actorId: string, fields: JsonObject = {}): Payload {
  const now = new Date().toISOString();
  return {
    accountEmail: "ops@example.test",
    content: "",
    is_outbound: false,
    status: "RECEIVED",
    error_code: null,
    error_message: null,
    message_handle: crypto.randomUUID(),
    date_sent: now,
    date_updated: now,
    from_number: actorId,
    number: actorId,
    to_number: LINE,
    was_downgraded: null,
    plan: "dedicated",
    media_url: "",
    message_type: "message",
    group_id: "",
    participants: [],
    send_style: "",
    opted_out: false,
    error_detail: null,
    sendblue_number: LINE,
    service: "iMessage",
    group_display_name: null,
    ...fields,
  };
}

export function text(actorId: string, words: string, fields: JsonObject = {}): Payload {
  return message(actorId, { content: words, ...fields });
}

export async function post(body: string, secret: string | null = WEBHOOK_SECRET): Promise<number> {
  const headers = new Headers({ "content-type": "application/json" });
  if (secret !== null) headers.set("sb-signing-secret", secret);
  const response = await SELF.fetch("https://imessage.test/webhook", { method: "POST", headers, body });
  await response.text();
  return response.status;
}

export async function webhook(payload: Payload | JsonObject): Promise<number> {
  return await post(JSON.stringify(payload));
}

async function control(path: string, value?: JsonValue): Promise<Response> {
  return await bindings.SENDBLUE_API.fetch(`https://control.test/${path}`, value === undefined ? undefined : { method: "POST", body: JSON.stringify(value) });
}
export async function sendblueState(): Promise<{ calls: SendblueCall[]; accepted: Accepted[]; uploads: Record<string, { filename: string; type: string; bytes: number[] }> }> {
  return await (await control("state")).json();
}
/** What the next matching calls answer instead; `accept` still sends, as when only Sendblue's answer is lost. */
export async function plan(...plans: Plan[]): Promise<void> { await control("plan", plans); }
export async function setContent(value: { path: string; size?: number; type?: string; failures?: number; status?: number; declared?: number }): Promise<void> { await control("content", value); }
export async function optOut(number: string): Promise<void> { await control("opt-out", { number }); }
/** Lets Sendblue send this person media, as it does once they have written to the line. */
export async function replied(number: string): Promise<void> { await control("replied", { number }); }

/** What one person received from the line. */
export async function received(actorId: string): Promise<Accepted[]> {
  return (await sendblueState()).accepted.filter((entry) => entry.number === actorId);
}
export function contents(entries: Accepted[]): string[] {
  return entries.map((entry) => entry.content ?? entry.mediaUrl ?? "");
}
export async function callsTo(endpoint: string): Promise<SendblueCall[]> {
  return (await sendblueState()).calls.filter((call) => call.endpoint === endpoint);
}

export async function gatewayCalls(): Promise<GatewayCall[]> {
  return await (await bindings.GATEWAY.fetch("https://gateway.test/calls")).json();
}
export async function inbound(id: string): Promise<GatewayCall | undefined> {
  return (await gatewayCalls()).find((call) => call.call === "adapter.inbound" && call.args?.message?.messageId === id);
}
export async function setRedeemResult(value: JsonObject | null): Promise<void> {
  await bindings.GATEWAY.fetch("https://gateway.test/redeem-result", { method: "POST", body: value ? JSON.stringify(value) : "" });
}

export function peerOf(actorId: string): DurableObjectStub<ManagedIMessagePeer> {
  return bindings.MANAGED_IMESSAGE_PEER.getByName(`managed:${actorId}`);
}
export async function peerState(actorId: string): Promise<ManagedIMessagePeerState | undefined> {
  return await runInDurableObject(peerOf(actorId), async (_instance, state) => await state.storage.get<ManagedIMessagePeerState>(STATE_KEY));
}
export async function changePeerState(actorId: string, change: (state: ManagedIMessagePeerState) => ManagedIMessagePeerState): Promise<void> {
  await runInDurableObject(peerOf(actorId), async (_instance, context) => {
    const state = await context.storage.get<ManagedIMessagePeerState>(STATE_KEY);
    if (!state) throw new Error("The person has not written yet");
    await context.storage.put(STATE_KEY, change(state));
  });
}

export function channel(): deployedAdapter.ManagedIMessageChannel {
  return new deployedAdapter.ManagedIMessageChannel(createExecutionContext(), bindings);
}

/** Makes a link as the Kernel does for uid 1000: the platform holds its code until a sender sends it. */
export async function mintLink(installationId = INSTALLATION, canonicalOrigin = ORIGIN): Promise<{ code: string; url: string; words: string }> {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[byte & 31]).join("");
  const { url } = await channel().adapterPairingLink({ installationId }, { code, localUid: 1000, canonicalOrigin, expiresAt: Date.now() + 10 * 60_000 });
  return { code, url, words: decodeURIComponent(url.split("&body=")[1] ?? "") };
}

/** Waits for the adapter to hand a link's code to the Kernel, then connects as the Kernel would. */
export async function completePairing(code: string, installationId = INSTALLATION, canonicalOrigin = ORIGIN): Promise<AdapterPairingRoute> {
  await vi.waitFor(async () => {
    expect(await gatewayCalls()).toContainEqual(expect.objectContaining({ call: "redeemAdapterPairing", installation: { installationId }, input: { code } }));
  });
  const claim = bindings.MANAGED_IMESSAGE_PAIRING.getByName(`pair:${code}`);
  const prepared = await claim.prepare({ code, installationId, localUid: 1000, operationId: `pair-${code}`, canonicalOrigin });
  const active = { code, operationId: `pair-${code}`, route: prepared.route, canonicalOrigin };
  await claim.activate(active);
  await claim.finalize(active);
  return { ...prepared.route };
}

/** A person connected to a Ship, who has heard that they are. */
export async function linked(actorId = person(), installationId = INSTALLATION, canonicalOrigin = ORIGIN): Promise<{ actorId: string; code: string; route: AdapterPairingRoute }> {
  const link = await mintLink(installationId, canonicalOrigin);
  expect(await webhook(text(actorId, link.words))).toBe(200);
  await replied(actorId);
  const route = await completePairing(link.code, installationId, canonicalOrigin);
  await vi.waitFor(async () => expect(contents(await received(actorId))).toContain(`Connected to ${canonicalOrigin}`));
  return { actorId, code: link.code, route };
}

/** A message from the person that their Ship has. */
export async function wrote(actorId: string, words: string, fields: JsonObject = {}): Promise<Payload> {
  const sent = text(actorId, words, fields);
  expect(await webhook(sent)).toBe(200);
  await vi.waitFor(async () => expect(await inbound(sent.message_handle)).toBeDefined());
  return sent;
}

export type SendOptions = {
  deliveryId?: string;
  surface?: AdapterSurface;
  replyToId?: string;
  choices?: string[];
  action?: AdapterSendAction;
  media?: Array<{ type: "image" | "audio" | "video" | "document"; mimeType: string; filename?: string; size?: number; duration?: number; url?: string; body?: { offset: number; length: number } }>;
  body?: BinaryBody;
  hil?: AdapterDeliveryContext["hil"];
  processId?: string;
  runId?: string;
};

/** Sends as the Kernel does, through the adapter's own frame. */
export async function send(to: { actorId: string; route: AdapterPairingRoute }, words: string, options: SendOptions = {}) {
  const deliveryId = options.deliveryId ?? `delivery-${crypto.randomUUID()}`;
  const surface = options.surface ?? { kind: "dm" as const, id: to.actorId };
  const context: AdapterDeliveryContext = {
    deliveryId, accountId: "managed", actorId: to.actorId, surface, routeGeneration: to.route.generation,
    ...(options.hil ? { hil: options.hil } : undefined),
    ...(options.processId ? { processId: options.processId } : undefined),
    ...(options.runId ? { runId: options.runId } : undefined),
  };
  const frame: GatewayRequestFrame = {
    type: "req", id: crypto.randomUUID(), call: "adapter.send",
    args: {
      adapter: "imessage", accountId: "managed", deliveryId, surface, text: words,
      ...(options.replyToId ? { replyToId: options.replyToId } : undefined),
      ...(options.choices ? { choices: options.choices } : undefined),
      ...(options.action ? { action: options.action } : undefined),
      ...(options.media ? { media: options.media } : undefined),
    },
    ...(options.body ? { body: options.body } : undefined),
  };
  const response = await channel().adapterFrame({ installationId: to.route.installationId }, context, frame);
  if (!response.ok) throw new Error(response.error.message);
  return response.data;
}
