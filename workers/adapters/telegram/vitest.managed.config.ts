import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.managed.test.jsonc" },
      miniflare: {
        workers: [
          {
            name: "managed-telegram-gateway-test",
            modules: true,
            script: `
              import { WorkerEntrypoint } from "cloudflare:workers";
              const calls = [];
              let approvalReleased = false;
              let heldReleased = false;
              // Redeems answer paired unless a test sets another result, and wait while held.
              let redeemHeld = false;
              let redeemFails = false;
              let redeemResult = null;
              export class AdapterGatewayEntrypoint extends WorkerEntrypoint {
                async resolveInstallation(id) { return { found: true, installationId: id, state: id.startsWith("retired-") ? "retained" : "active", handle: "test", canonicalOrigin: "https://test.gsv.space" }; }
                async deploymentFrozen() { return false; }
                async serviceFrame(installation, frame) {
                  const bodyBytes = frame.body
                    ? Array.from(new Uint8Array(await new Response(frame.body.stream).arrayBuffer()))
                    : undefined;
                  calls.push({ installation, call: frame.call, args: frame.args, bodyBytes });
                  if (frame.args.message?.text === "__gateway_unavailable__") return null;
                  if (frame.args.message?.text === "__held__") {
                    const until = Date.now() + 5000;
                    while (!heldReleased && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
                  }
                  if (frame.args.message?.text === "__identity_revoked__") {
                    return { type: "res", id: frame.id, ok: true, data: { ok: true, droppedReason: "revoked_identity" } };
                  }
                  return {
                    type: "res",
                    id: frame.id,
                    ok: true,
                    data: {
                      ok: true,
                      reply: {
                        deliveryId: "gateway-reply:" + frame.args.deliveryId,
                        text: "Personal received " + frame.args.message.text,
                        replyToId: frame.args.message.messageId,
                      },
                    },
                  };
                }
                async linkedPeerFrame(installation, context, frame) {
                  calls.push({ installation, linkedContext: context, call: frame.call, args: frame.args });
                  if (frame.args.requestId === "held-retirement-approval") {
                    const until = Date.now() + 5000;
                    while (!approvalReleased && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
                  }
                  return {
                    type: "res",
                    id: frame.id,
                    ok: true,
                    data: {
                      ok: true,
                      pid: frame.args.pid,
                      requestId: frame.args.requestId,
                      decision: frame.args.decision,
                      resumed: true,
                      remembered: frame.args.remember === true,
                    },
                  };
                }
                async unlinkAdapterIdentity(installation, input) {
                  calls.push({ call: "unlinkAdapterIdentity", installation, input });
                  return { removed: true };
                }
                async redeemAdapterPairing(installation, input) {
                  calls.push({ call: "redeemAdapterPairing", installation, input });
                  const until = Date.now() + 5000;
                  while (redeemHeld && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
                  // A lost call, as when the Gateway or Kernel is briefly unreachable.
                  if (redeemFails) { redeemFails = false; throw new Error("Gateway unavailable"); }
                  return redeemResult ?? { paired: true };
                }
                async fetch(request) {
                  if (new URL(request.url).pathname === "/release-approval") approvalReleased = true;
                  if (new URL(request.url).pathname === "/release-held") heldReleased = true;
                  if (new URL(request.url).pathname === "/hold-redeem") redeemHeld = true;
                  if (new URL(request.url).pathname === "/release-redeem") redeemHeld = false;
                  if (new URL(request.url).pathname === "/fail-next-redeem") redeemFails = true;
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
            name: "managed-telegram-api-test",
            modules: true,
            script: `
              const messages = [];
              let nextMessageId = 100;
              // The first text carrying this marker is answered with 429, the
              // way Telegram throttles a chat, so tests can watch a delivery resume.
              const rateLimitedChats = new Set();
              export default {
                async fetch(request) {
                  const url = new URL(request.url);
                  if (request.method === "GET" && url.pathname === "/messages") {
                    return Response.json(messages);
                  }
                  if (request.method === "GET" && url.pathname.includes("/file/")) {
                    const bytes = new Uint8Array([1, 2, 3, 4]);
                    return new Response(bytes, {
                      headers: { "content-length": String(bytes.byteLength) },
                    });
                  }
                  const method = url.pathname.split("/").at(-1);
                  let body;
                  if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
                    body = {};
                    for (const [key, value] of await request.formData()) {
                      body[key] = typeof value === "string"
                        ? ["photo", "video", "audio", "document"].includes(key)
                          ? { bytes: Array.from(value, (character) => character.charCodeAt(0)) }
                          : value
                        : {
                            name: value.name,
                            type: value.type,
                            size: value.size,
                            bytes: Array.from(new Uint8Array(await value.arrayBuffer())),
                          };
                    }
                  } else {
                    body = await request.json();
                  }
                  if (method === "getFile") {
                    return Response.json({
                      ok: true,
                      result: {
                        file_id: body.file_id,
                        file_size: 4,
                        file_path: "voice/test.ogg",
                      },
                    });
                  }
                  if (method === "sendMessage" || method === "sendRichMessage") {
                    const text = body.text ?? body.rich_message?.markdown ?? "";
                    if (text.includes("__rate_limit_once__") && !rateLimitedChats.has(String(body.chat_id))) {
                      rateLimitedChats.add(String(body.chat_id));
                      return Response.json(
                        { ok: false, error_code: 429, description: "Too Many Requests: retry after 1", parameters: { retry_after: 1 } },
                        { status: 429 },
                      );
                    }
                    if (text === "__missing_send_result__") {
                      messages.push({ method, body: { ...body, text }, result: null });
                      return Response.json({ ok: true });
                    }
                    const result = { message_id: nextMessageId++ };
                    messages.push({ method, body: { ...body, text }, result, sentAt: Date.now() });
                    return Response.json({ ok: true, result });
                  }
                  if (["sendPhoto", "sendVideo", "sendAudio", "sendDocument"].includes(method)) {
                    const result = { message_id: nextMessageId++ };
                    messages.push({ method, body, result });
                    return Response.json({ ok: true, result });
                  }
                  if (method === "sendMediaGroup") {
                    const result = (typeof body.media === "string" ? JSON.parse(body.media) : body.media).map(() => ({ message_id: nextMessageId++ }));
                    messages.push({ method, body, result });
                    return Response.json({ ok: true, result });
                  }
                  if (method === "sendChatAction") {
                    messages.push({ method, body, result: true });
                    return Response.json({ ok: true, result: true });
                  }
                  if (method === "answerCallbackQuery" || method === "editMessageText") {
                    messages.push({ method, body, result: true });
                    return Response.json({ ok: true, result: true });
                  }
                  return Response.json({ ok: false, error_code: 400 }, { status: 400 });
                },
              };
            `,
          },
        ],
      },
    }),
  ],
  test: {
    include: ["test/managed-flow.test.ts", "test/retirement.test.ts", "test/recovery.test.ts", "test/delivery.test.ts"],
    // Paragraph messages are paced one second apart, so one flow spans several seconds.
    testTimeout: 30_000,
  },
});
