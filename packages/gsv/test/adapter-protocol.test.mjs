import assert from "node:assert/strict";
import test from "node:test";

import {
  adapterDeliveryContextSchema,
  adapterDisplayName,
  isAdapterAccountStatus,
  isAdapterConnectChallenge,
  isAdapterInboundResult,
  isAdapterWorkerActivityResult,
  isAdapterWorkerConnectResult,
  isAdapterWorkerDisconnectResult,
  isAdapterProviderSendResult,
  isAdapterWorkerStatusResult,
} from "../dist/protocol/adapters.js";
import { adapterSendResultSchema, isAdapterConnectResult } from "../dist/protocol/syscalls/adapter.js";
import {
  adapterServiceDescriptorSchema,
  adapterTargetCancelResultSchema,
  adapterTargetDescriptorListSchema,
  adapterTargetIdentitySchema,
  adapterTargetResponseFrameSchema,
} from "../dist/services/adapters.js";

test("validates an open-ended adapter service descriptor", () => {
  const descriptor = {
    version: 1,
    id: "matrix",
    displayName: "Matrix",
    capabilities: {
      connect: true,
      disconnect: true,
      send: true,
      status: true,
      activity: false,
      pairing: false,
      surfaces: ["dm", "group"],
      media: { inbound: ["image"], outbound: ["image", "document"] },
    },
  };

  assert.equal(adapterServiceDescriptorSchema.safeParse(descriptor).success, true);
  assert.equal(adapterServiceDescriptorSchema.safeParse({
    ...descriptor,
    capabilities: { ...descriptor.capabilities, targets: true },
  }).success, true);
  assert.equal(adapterServiceDescriptorSchema.safeParse({
    ...descriptor,
    id: "Matrix Plugin",
  }).success, false);
});

test("names each messenger as people know it", () => {
  assert.deepEqual(["whatsapp", "imessage", "telegram", "matrix"].map(adapterDisplayName), ["WhatsApp", "iMessage", "Telegram", "Matrix"]);
});

test("validates structured adapter delivery context", () => {
  const context = {
    deliveryId: "run-1:hil:hil-1",
    accountId: "account-1",
    actorId: "actor-1",
    surface: { kind: "dm", id: "surface-1" },
    processId: "proc-1",
    runId: "run-1",
    hil: {
      pid: "proc-1",
      requestId: "hil-1",
      runId: "run-1",
      callId: "call-1",
      toolName: "Shell",
      syscall: "shell.exec",
      target: "gsv",
      args: { input: "date" },
      createdAt: 1,
    },
  };
  assert.equal(adapterDeliveryContextSchema.safeParse(context).success, true);
  assert.equal(adapterDeliveryContextSchema.safeParse({
    ...context,
    hil: { ...context.hil, requestId: undefined },
  }).success, false);
});

test("validates adapter target discovery and response frames", () => {
  assert.equal(adapterTargetIdentitySchema.safeParse({
    accountId: "workspace-1",
    actorId: "user-1",
    routeGeneration: "route-1",
  }).success, true);
  assert.equal(adapterTargetDescriptorListSchema.safeParse([{
    id: "workspace",
    label: "Slack — Acme",
    description: "Slack workspace",
    platform: "slack",
    version: "web-api",
    implements: ["shell.exec"],
  }]).success, true);
  assert.equal(adapterTargetDescriptorListSchema.safeParse([{
    id: "Workspace 1",
    label: "Slack",
    description: "",
    platform: "slack",
    version: "",
    implements: ["shell.exec"],
  }]).success, false);
  assert.equal(adapterTargetResponseFrameSchema.safeParse({
    type: "res",
    id: "request-1",
    ok: true,
    data: { status: "completed", output: "ok\n", exitCode: 0 },
  }).success, true);
  assert.equal(adapterTargetResponseFrameSchema.safeParse({
    type: "res",
    id: "request-1",
    ok: false,
    error: { code: 502, message: "" },
  }).success, false);
  assert.equal(adapterTargetCancelResultSchema.safeParse({ cancelled: true }).success, true);
});

test("validates adapter inbound results at the shared protocol boundary", () => {
  assert.equal(isAdapterInboundResult({
    ok: true,
    delivered: {
      uid: 1000,
      pid: "init:1000",
      runId: "run-1",
      queued: false,
    },
    reply: {
      deliveryId: "reply-1",
      text: "Done",
    },
  }), true);
  assert.equal(isAdapterInboundResult({
    ok: true,
    replayed: "completed",
  }), true);
});

test("rejects malformed adapter inbound results", () => {
  assert.equal(isAdapterInboundResult({ ok: true, replayed: "later" }), false);
  assert.equal(isAdapterInboundResult({
    ok: true,
    delivered: { uid: 1000, pid: "init:1000", runId: "run-1" },
  }), false);
  assert.equal(isAdapterInboundResult({
    ok: true,
    reply: { text: "missing delivery id" },
  }), false);
});

test("round-trips QR connect challenges with rendering and expiry metadata", () => {
  const challenge = {
    type: "qr",
    message: "Scan in Linked Devices",
    data: "provider-secret-qr-payload",
    format: "raw",
    expiresAt: 1_800_000_000_000,
    extra: { refreshAfter: 30_000 },
  };
  const roundTripped = JSON.parse(JSON.stringify(challenge));

  assert.equal(isAdapterConnectChallenge(roundTripped), true);
  assert.deepEqual(roundTripped, challenge);
});

test("rejects unsafe or incomplete connect challenge shapes", () => {
  assert.equal(isAdapterConnectChallenge({ type: "qr", format: "raw" }), false);
  assert.equal(isAdapterConnectChallenge({ type: "qr", data: "value", format: "html" }), false);
  assert.equal(isAdapterConnectChallenge({ type: "qr", data: "value", expiresAt: Number.NaN }), false);
  assert.equal(isAdapterConnectChallenge({ type: "oauth", extra: [] }), false);
});

test("validates complete adapter connect results without exposing challenge data", () => {
  assert.equal(isAdapterConnectResult({
    ok: true,
    adapter: "whatsapp",
    accountId: "default",
    connected: false,
    authenticated: false,
    challenge: { type: "qr", data: "secret", format: "raw" },
  }), true);
  assert.equal(isAdapterConnectResult({
    ok: true,
    adapter: "whatsapp",
    accountId: "legacy",
    connected: false,
    authenticated: false,
    challenge: { type: "qr", data: "legacy-secret" },
  }), true);
  assert.equal(isAdapterConnectResult({
    ok: true,
    adapter: "whatsapp",
    accountId: "default",
    challenge: { type: "qr", data: "secret" },
  }), false);
  assert.equal(isAdapterConnectResult({ ok: false, error: "worker unavailable" }), true);
});

test("validates private adapter worker connect results at the gateway boundary", () => {
  assert.equal(isAdapterWorkerConnectResult({
    ok: true,
    connected: false,
    authenticated: false,
    challenge: { type: "qr", data: "secret", format: "raw" },
  }), true);
  assert.equal(isAdapterWorkerConnectResult({
    ok: true,
    message: "Connected",
    connected: true,
    authenticated: true,
  }), true);
  assert.equal(isAdapterWorkerConnectResult({ ok: true, message: "Connected" }), false);
  assert.equal(isAdapterWorkerConnectResult({ ok: false, error: "bad credentials" }), true);
  assert.equal(isAdapterWorkerConnectResult({ ok: false, error: "" }), false);
  assert.equal(isAdapterWorkerConnectResult({
    ok: true,
    challenge: { type: "qr", format: "raw" },
  }), false);
  assert.equal(isAdapterWorkerConnectResult({ ok: true, connected: "yes" }), false);
});

test("validates adapter worker and provider results", () => {
  assert.equal(isAdapterWorkerDisconnectResult({ ok: true, message: "Disconnected" }), true);
  assert.equal(isAdapterWorkerDisconnectResult({ ok: false, error: "" }), false);

  assert.equal(isAdapterProviderSendResult({
    ok: true,
    messageId: "provider-1",
    deduplicated: false,
  }), true);
  assert.equal(isAdapterProviderSendResult({
    ok: true,
    messageId: "provider-1",
    messageIds: ["provider-1", "provider-2"],
    deduplicated: false,
  }), true);
  assert.equal(isAdapterProviderSendResult({
    ok: true,
    messageId: "provider-1",
    messageIds: [1],
    deduplicated: false,
  }), false);
  assert.equal(isAdapterProviderSendResult({
    ok: false,
    error: "unknown outcome",
    ambiguous: true,
  }), true);
  assert.equal(isAdapterProviderSendResult({
    ok: false,
    error: "unknown outcome",
    ambiguous: "yes",
  }), false);
  assert.equal(isAdapterProviderSendResult({
    ok: false,
    error: "contradictory outcome",
    retryable: true,
    ambiguous: true,
  }), false);

  assert.equal(isAdapterWorkerActivityResult({ ok: true }), true);
  assert.equal(isAdapterWorkerActivityResult({ ok: false, error: "" }), false);

  const status = {
    accountId: "default",
    connected: true,
    authenticated: true,
    mode: "websocket",
    lastActivity: 123,
    extra: { selfE164: "+15555550123" },
  };
  assert.equal(isAdapterAccountStatus(status), true);
  assert.equal(isAdapterWorkerStatusResult([status]), true);
  assert.equal(isAdapterWorkerStatusResult([{ ...status, authenticated: "yes" }]), false);
  assert.equal(isAdapterWorkerStatusResult([{ ...status, accountId: " default " }]), false);
  assert.equal(isAdapterWorkerStatusResult({ accounts: [status] }), false);
});

test("reports every provider message id of a split delivery", () => {
  const result = {
    ok: true,
    adapter: "whatsapp",
    accountId: "managed",
    surfaceId: "34600000000",
    deliveryId: "delivery-1",
    messageId: "wamid.1",
    messageIds: ["wamid.1", "wamid.2"],
  };
  assert.deepEqual(adapterSendResultSchema.parse(result), result);
  assert.equal(adapterSendResultSchema.safeParse({ ...result, messageIds: "wamid.1" }).success, false);
});
