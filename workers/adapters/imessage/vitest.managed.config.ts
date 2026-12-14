import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.managed.test.jsonc" },
      miniflare: {
        workers: [
          {
            name: "managed-imessage-gateway-test",
            modules: true,
            script: `
              import { WorkerEntrypoint } from "cloudflare:workers";
              const calls = [];
              // Redeems answer paired unless a test sets another result.
              let redeemResult = null;
              let flaked = false;
              export class AdapterGatewayEntrypoint extends WorkerEntrypoint {
                async resolveInstallation(id) { return { found: true, installationId: id, state: id.startsWith("retired-") ? "retained" : "active", handle: "test", canonicalOrigin: "https://test.gsv.space" }; }
                async serviceFrame(installation, frame) {
                  const bodyBytes = frame.body
                    ? Array.from(new Uint8Array(await new Response(frame.body.stream).arrayBuffer()))
                    : undefined;
                  calls.push({ installation, call: frame.call, args: frame.args, bodyBytes });
                  const text = frame.args.message?.text ?? "";
                  if (text === "__gateway_unavailable__") return null;
                  if (text === "__identity_revoked__") {
                    return { type: "res", id: frame.id, ok: true, data: { ok: true, droppedReason: "revoked_identity" } };
                  }
                  const data = { ok: true };
                  if (text.startsWith("__answer__")) data.reply = { deliveryId: "gateway-reply:" + frame.args.deliveryId, text: "Answering " + text, replyToId: frame.args.message.messageId };
                  return { type: "res", id: frame.id, ok: true, data };
                }
                async linkedPeerFrame(installation, context, frame) {
                  calls.push({ installation, linkedContext: context, call: frame.call, args: frame.args });
                  // The first answer to this request finds the Kernel unreachable.
                  if (frame.args.requestId === "flaky-approval" && !flaked) {
                    flaked = true;
                    throw new Error("Kernel unavailable");
                  }
                  if (frame.args.requestId === "obsolete-approval") {
                    return { type: "res", id: frame.id, ok: false, error: { code: 404, message: "Process not found: proc-deleted", retryable: false } };
                  }
                  return { type: "res", id: frame.id, ok: true, data: { ok: true, pid: frame.args.pid, requestId: frame.args.requestId, decision: frame.args.decision, resumed: true, remembered: frame.args.remember === true } };
                }
                async unlinkAdapterIdentity(installation, input) {
                  calls.push({ call: "unlinkAdapterIdentity", installation, input });
                  return { removed: true };
                }
                async redeemAdapterPairing(installation, input) {
                  calls.push({ call: "redeemAdapterPairing", installation, input });
                  return redeemResult ?? { paired: true };
                }
                async fetch(request) {
                  if (new URL(request.url).pathname === "/redeem-result") {
                    const result = await request.text();
                    redeemResult = result ? JSON.parse(result) : null;
                  }
                  return Response.json(calls);
                }
              }
            `,
          },
          {
            name: "managed-imessage-sendblue-test",
            modules: true,
            // Reads an uploaded file as a file, as Sendblue does, rather than as text.
            compatibilityDate: "2026-07-29",
            script: `
              // A stand-in for Sendblue that refuses what its documentation says it refuses, so a request
              // Sendblue would not take fails here too. Every call is listed; "accepted" is what people received.
              const LINE = "+13055550100";
              const calls = [];
              const accepted = [];
              const uploads = new Map();
              // What the next calls to an endpoint answer instead: { endpoint, number?, status, body?, accept? }.
              const planned = [];
              const content = new Map();
              const optedOut = new Set();
              const repliedBy = new Set();
              let nextHandle = 1;
              const failure = (status, body) => Response.json(body ?? { status: "ERROR", error_message: "Something went wrong" }, { status });
              const handle = /^(\\+[1-9][0-9]{6,14}|[^@\\s]+@[^@\\s]+)$/;
              function authorized(request) {
                return request.headers.get("sb-api-key-id") === "test-key-id" && request.headers.get("sb-api-secret-key") === "test-secret-key";
              }
              function take(endpoint, number) {
                const index = planned.findIndex((entry) => entry.endpoint === endpoint && (!entry.number || entry.number === number));
                return index < 0 ? null : planned.splice(index, 1)[0];
              }
              async function sendMessage(request) {
                const body = await request.json();
                const idempotencyKey = request.headers.get("idempotency-key");
                calls.push({ endpoint: "send-message", body, idempotencyKey });
                if (!authorized(request)) return failure(401, { status: "ERROR", error_message: "Unauthorized" });
                if (body.from_number !== LINE || !handle.test(body.number ?? "")) return failure(400, { status: "ERROR", error_code: 4000, error_message: "Invalid number" });
                if (!body.content && !body.media_url) return failure(400, { status: "ERROR", error_code: 4000, error_message: "content or media_url is required" });
                if (body.content && body.content.length > 18996) return failure(400, { status: "ERROR", error_code: 4000, error_message: "content is too long" });
                if (body.media_url && !/^https:\\/\\/storage\\.googleapis\\.com\\/inbound-file-store\\/[^?#]+\\.[A-Za-z0-9]{2,5}$/.test(body.media_url)) {
                  return failure(400, { status: "ERROR", error_code: 4000, error_message: "media_url must end with a file extension" });
                }
                if (optedOut.has(body.number)) return failure(400, { status: "DECLINED", error_key: "OPTED_OUT", error_code: 4002, error_message: "Recipient has opted out" });
                if (body.media_url && !repliedBy.has(body.number)) {
                  return failure(400, { status: "DECLINED", error_key: "PRE_REPLY_CONTENT_BLOCKED", error_code: 4007, error_message: "Media can't be sent before the contact replies" });
                }
                let planning = take("send-message", body.number);
                // A line without inline replies refuses a quote; the same words without it go through.
                if (planning?.quotes === false) {
                  if (body.reply_to) return failure(400, { status: "ERROR", error_code: 4000, error_message: "reply_to is not supported on this line" });
                  planning = null;
                }
                if (planning && !planning.accept) return failure(planning.status, planning.body);
                const messageHandle = "handle-out-" + nextHandle++;
                accepted.push({ number: body.number, content: body.content, mediaUrl: body.media_url, replyTo: body.reply_to?.message_handle, messageHandle, idempotencyKey });
                if (planning) return failure(planning.status, planning.body);
                return Response.json({ status: "QUEUED", message_handle: messageHandle, number: body.number, from_number: LINE, content: body.content ?? "" }, { status: 202 });
              }
              async function uploadFile(request) {
                if (!authorized(request)) return failure(401);
                const form = await request.formData();
                const file = form.get("file");
                const planning = take("upload-file");
                calls.push({ endpoint: "upload-file", body: { filename: file?.name, type: file?.type, size: file?.size } });
                if (planning) return failure(planning.status, planning.body);
                if (!file || typeof file === "string") return failure(400, { status: "ERROR", error_message: "file is required" });
                const id = crypto.randomUUID();
                const url = "https://storage.googleapis.com/inbound-file-store/" + id + "-" + file.name;
                uploads.set(url, { filename: file.name, type: file.type, bytes: Array.from(new Uint8Array(await file.arrayBuffer())) });
                return Response.json({ media_url: url, mediaObjectId: id }, { status: 201 });
              }
              async function simple(endpoint, request) {
                const body = await request.json();
                calls.push({ endpoint, body });
                if (!authorized(request)) return failure(401);
                const planning = take(endpoint, body.number ?? body.message_handle);
                if (planning) return failure(planning.status, planning.body);
                if (body.from_number !== LINE) return failure(400, { status: "ERROR", error_message: "from_number is not a line on this account" });
                if (endpoint === "send-reaction") {
                  if (!body.message_handle || !body.reaction) return failure(400, { status: "ERROR", error_message: "message_handle and reaction are required" });
                  return Response.json({ status: "success", message: "Reaction sent" });
                }
                return Response.json({ status: "SENT", number: body.number });
              }
              export default {
                async fetch(request) {
                  const url = new URL(request.url);
                  const control = url.hostname === "control.test" ? url.pathname.slice(1) : null;
                  if (control === "state") return Response.json({ calls, accepted, uploads: Object.fromEntries(uploads) });
                  if (control === "plan") { planned.push(...await request.json()); return new Response(null, { status: 204 }); }
                  if (control === "content") { const entry = await request.json(); content.set(entry.path, entry); return new Response(null, { status: 204 }); }
                  if (control === "opt-out") { optedOut.add((await request.json()).number); return new Response(null, { status: 204 }); }
                  // A contact who has written by iMessage may receive media; tests say when.
                  if (control === "replied") { repliedBy.add((await request.json()).number); return new Response(null, { status: 204 }); }
                  if (url.hostname === "api.sendblue.com" && request.method === "POST") {
                    if (url.pathname === "/api/send-message") return await sendMessage(request);
                    if (url.pathname === "/api/upload-file") return await uploadFile(request);
                    if (url.pathname === "/api/send-typing-indicator") return await simple("send-typing-indicator", request);
                    if (url.pathname === "/api/send-reaction") return await simple("send-reaction", request);
                    if (url.pathname === "/api/mark-read") return await simple("mark-read", request);
                  }
                  if (url.hostname === "cdn.sendblue.test" && request.method === "GET") {
                    calls.push({ endpoint: "media", body: { path: url.pathname } });
                    const entry = content.get(url.pathname) ?? {};
                    if (entry.failures > 0) { entry.failures -= 1; return new Response("busy", { status: 503 }); }
                    if (entry.status) return new Response("gone", { status: entry.status });
                    const bytes = new Uint8Array(entry.size ?? 4).fill(7);
                    return new Response(bytes, { headers: { "content-type": entry.type ?? "application/octet-stream", ...(entry.declared ? { "content-length": String(entry.declared) } : undefined) } });
                  }
                  return failure(404, { status: "ERROR", error_message: "Not found" });
                },
              };
            `,
          },
        ],
      },
    }),
  ],
  test: { include: ["test/managed-flow.test.ts", "test/delivery.test.ts", "test/retirement.test.ts"], testTimeout: 30_000 },
});
