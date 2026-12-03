import { exceptionDiagnostics } from "../../../../packages/gsv/src/diagnostics.js";
import { managedIMessageConfigured, sendblueFromNumber, sendblueWebhookSecret, type ManagedIMessageConfigEnv } from "./managed-config";
import type { ManagedIMessagePeer } from "./managed-peer";
import { normalizeSendblueWebhook, verifySendblueSecret } from "./sendblue-webhook";

export type ManagedIMessageHttpEnv = ManagedIMessageConfigEnv & {
  MANAGED_IMESSAGE_PEER: DurableObjectNamespace<ManagedIMessagePeer>;
};

/** One message's webhook is small; a long text is about 16 KiB. */
const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

export async function handleManagedIMessageRequest(request: Request, env: ManagedIMessageHttpEnv): Promise<Response> {
  const url = new URL(request.url);
  const reading = request.method === "GET" || request.method === "HEAD";
  if (reading && (url.pathname === "/" || url.pathname === "/health")) {
    return Response.json({ service: "gsv-managed-imessage", status: "ok", configured: managedIMessageConfigured(env) });
  }
  if (request.method === "POST" && url.pathname === "/webhook") return await receiveWebhook(request, env);
  await request.body?.cancel("Not Found").catch(() => undefined);
  return new Response("Not Found", { status: 404 });
}

/**
 * Sendblue signs nothing: it sends the secret configured for the webhook in `sb-signing-secret`.
 * That secret is checked before the body is read, and the body only names a person, never a Ship;
 * the person's own link decides where their message goes.
 */
async function receiveWebhook(request: Request, env: ManagedIMessageHttpEnv): Promise<Response> {
  const secret = sendblueWebhookSecret(env);
  const line = sendblueFromNumber(env);
  if (!secret || !line) {
    await request.body?.cancel("Webhook is not configured").catch(() => undefined);
    return Response.json({ ok: false, error: "Webhook is not configured" }, { status: 503 });
  }
  if (!await verifySendblueSecret(request.headers.get("sb-signing-secret"), secret)) {
    await request.body?.cancel("Forbidden").catch(() => undefined);
    return Response.json({ ok: false, error: "Forbidden" }, { status: 403 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await readBoundedBytes(request, MAX_WEBHOOK_BODY_BYTES)));
  } catch (error) {
    return Response.json({ ok: false, error: "Invalid Sendblue notification" }, { status: error instanceof BodyTooLargeError ? 413 : 400 });
  }
  const outcome = normalizeSendblueWebhook(payload, line);
  if (outcome.kind === "invalid") return Response.json({ ok: false, error: "Invalid Sendblue notification" }, { status: 400 });
  if (outcome.kind === "delivery-failed") {
    // A message Sendblue accepted and then failed to send; the delivery already counted as sent.
    console.warn(JSON.stringify({ component: "managed_imessage", event: "delivery_failed_after_acceptance", errorCode: outcome.errorCode, errorKey: outcome.errorKey, service: outcome.service }));
    return Response.json({ ok: true });
  }
  if (outcome.kind === "ignored") {
    if (outcome.why === "other-line" || outcome.why === "unknown") {
      console.info(JSON.stringify({ component: "managed_imessage", event: "webhook_ignored", why: outcome.why }));
    }
    return Response.json({ ok: true });
  }
  const { event } = outcome;
  const actorId = event.kind === "message" ? event.inbound.actorId : event.source.actorId;
  try {
    await env.MANAGED_IMESSAGE_PEER.getByName(`managed:${actorId}`).handleWebhook(event);
  } catch (error) {
    console.warn(JSON.stringify({ component: "managed_imessage", event: "inbound_backlog_rejected", diagnostics: exceptionDiagnostics(error) }));
    // Sendblue retries a 5xx up to three times; a delivery already accepted is recognized by its handle.
    return Response.json({ ok: false, error: "Sendblue notification could not be accepted" }, { status: 503 });
  }
  return Response.json({ ok: true });
}

async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = request.headers.get("Content-Length");
  if (declared && (/^[0-9]+$/.test(declared) ? Number(declared) : Infinity) > maxBytes) {
    await request.body?.cancel("Sendblue webhook body exceeds limit").catch(() => undefined);
    throw new BodyTooLargeError();
  }
  if (!request.body) throw new Error("Sendblue webhook body is required");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel("Sendblue webhook body exceeds limit").catch(() => undefined);
        throw new BodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

class BodyTooLargeError extends Error {}
