import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject } from "../../../../packages/gsv/src/protocol/json.js";
import {
  downloadSendblueMedia, markSendblueRead, SendblueApiError, sendSendblueMessage, sendSendblueReaction, sendSendblueTyping, uploadSendblueFile,
  type SendblueMessage,
} from "./sendblue-api";

const CREDENTIALS = { keyId: "key-id", secretKey: "secret-key", fromNumber: "+13055550100" };
const queued = () => Response.json({ status: "QUEUED", message_handle: "handle-1" }, { status: 202 });
const refused = (status: number, body: JsonObject) => Response.json(body, { status });

/** A Sendblue that gives each answer in turn, or throws it. */
function sendblue(...answers: Array<Response | Error>) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  return {
    requests,
    fetch: async (url: string, init: RequestInit = {}) => {
      requests.push({ url, init });
      const answer = answers.shift() ?? queued();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

async function failure(work: Promise<unknown>): Promise<SendblueApiError> {
  const error = await work.then(() => null, (cause: unknown) => cause);
  if (!(error instanceof SendblueApiError)) throw new Error("Expected Sendblue to refuse");
  return error;
}

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  vi.spyOn(console, "warn").mockImplementation((entry: string) => { logged.push(entry); });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); });

describe("sending a message", () => {
  const send = (api: ReturnType<typeof sendblue>, message: SendblueMessage = { content: "private words" }) =>
    sendSendblueMessage(CREDENTIALS, "+14155550123", message, "key-1", api.fetch);

  it("sends from the line with the keys and the idempotency key", async () => {
    const api = sendblue();
    expect(await send(api, { content: "hello", replyTo: "handle-in" })).toEqual({ status: "QUEUED", messageHandle: "handle-1" });
    const [request] = api.requests;
    expect(request!.url).toBe("https://api.sendblue.com/api/send-message");
    const headers = new Headers(request!.init.headers);
    expect([headers.get("sb-api-key-id"), headers.get("sb-api-secret-key"), headers.get("idempotency-key")]).toEqual(["key-id", "secret-key", "key-1"]);
    expect(JSON.parse(String(request!.init.body))).toEqual({ number: "+14155550123", from_number: "+13055550100", content: "hello", reply_to: { message_handle: "handle-in" } });
  });

  it.each([
    ["a person who opted out", refused(400, { status: "ERROR", error_code: 402, error_message: "OPTED_OUT", error_key: "OPTED_OUT", error_reason: "SpamRule" }), "permanent", "recipient-opted-out"],
    ["a blocked number", refused(400, { status: "ERROR", error_code: 4002, error_message: "Number is blacklisted" }), "permanent", "recipient-unreachable"],
    ["a file before the person replied", refused(400, { status: "DECLINED", error_key: "PRE_REPLY_CONTENT_BLOCKED", error_code: 4007 }), "permanent", "reply-required"],
    ["a line out of new contacts", refused(400, { status: "DECLINED", error_key: "PRE_REPLY_LIMIT_REACHED", error_code: 4009 }), "permanent", "reply-required"],
    ["a line's daily limit", refused(400, { status: "DECLINED", error_key: "LINE_DAILY_LIMIT_REACHED", error_code: 429 }), "permanent", "quota-exhausted"],
    ["an account's SMS limit", refused(400, { status: "DECLINED", error_code: "SMS_LIMIT_REACHED" }), "permanent", "quota-exhausted"],
    ["the request rate", refused(429, { status: "ERROR", error_message: "Too many requests", error_code: 429 }), "retryable", undefined],
    ["the sending rate", refused(400, { status: "ERROR", error_code: 4001 }), "retryable", undefined],
    ["a server that may have queued it", refused(503, { status: "ERROR" }), "ambiguous", undefined],
    ["a malformed request", refused(400, { status: "ERROR", error_code: 4000, error_message: "content is required" }), "permanent", undefined],
    ["wrong keys", refused(401, { status: "ERROR", message: "Unauthorized" }), "permanent", undefined],
  ])("classifies %s", async (_name, answer, kind, reason) => {
    const error = await failure(send(sendblue(answer)));
    expect([error.kind, error.reason]).toEqual([kind, reason]);
  });

  it("takes an accepted answer that says the message was declined as a refusal", async () => {
    const error = await failure(send(sendblue(Response.json({ status: "DECLINED", error_key: "OPTED_OUT" }))));
    expect([error.kind, error.reason]).toEqual(["permanent", "recipient-opted-out"]);
  });

  it("calls an answer it can't read, or none, an unknown outcome", async () => {
    expect((await failure(send(sendblue(new Response("<html>", { status: 200 }))))).kind).toBe("ambiguous");
    expect((await failure(send(sendblue(new TypeError("Network connection lost")))))).toMatchObject({ kind: "ambiguous" });
  });

  it("logs what tells failures apart, without the words or the number", async () => {
    await failure(send(sendblue(refused(400, { status: "DECLINED", error_key: "OPTED_OUT", error_code: 4002, message: "+14155550123 opted out" }))));
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0]!)).toMatchObject({ component: "managed_imessage", event: "api_call_failed", endpoint: "send-message", status: 400, errorKey: "OPTED_OUT", errorCode: "4002" });
    expect(logged[0]).not.toContain("private words");
    expect(logged[0]).not.toContain("4155550123");
  });
});

describe("uploading a file", () => {
  const upload = (api: ReturnType<typeof sendblue>) => uploadSendblueFile(CREDENTIALS, { bytes: new Uint8Array([1, 2]), filename: "a.jpg", mimeType: "image/jpeg" }, api.fetch);

  it("posts the file and answers with its address", async () => {
    const api = sendblue(Response.json({ media_url: "https://storage.googleapis.com/inbound-file-store/x-a.jpg" }, { status: 201 }));
    expect(await upload(api)).toBe("https://storage.googleapis.com/inbound-file-store/x-a.jpg");
    const body = api.requests[0]!.init.body;
    const file = body instanceof FormData ? body.get("file") : null;
    expect(file instanceof File ? [file.name, file.type, file.size] : null).toEqual(["a.jpg", "image/jpeg", 2]);
  });

  it("tries again after any failure but a refusal, since an upload sends nobody anything", async () => {
    expect((await failure(upload(sendblue(refused(502, {})))))).toMatchObject({ kind: "retryable" });
    expect((await failure(upload(sendblue(new TypeError("reset")))))).toMatchObject({ kind: "retryable" });
    expect((await failure(upload(sendblue(Response.json({ media_url: "http://plain.example/a.jpg" }, { status: 201 })))))).toMatchObject({ kind: "retryable" });
    expect((await failure(upload(sendblue(refused(413, { status: "ERROR", message: "File too large" })))))).toMatchObject({ kind: "permanent" });
  });
});

describe("typing, tapbacks and read receipts", () => {
  it("sends each as Sendblue documents it", async () => {
    const api = sendblue(Response.json({ status: "SENT" }), Response.json({ status: "SENT" }), Response.json({ status: "success" }), Response.json({ status: "SENT" }));
    await sendSendblueTyping(CREDENTIALS, "+14155550123", "start", api.fetch);
    await sendSendblueTyping(CREDENTIALS, "+14155550123", "stop", api.fetch);
    await sendSendblueReaction(CREDENTIALS, "handle-in", "-👀", api.fetch);
    await markSendblueRead(CREDENTIALS, "+14155550123", api.fetch);
    expect(api.requests.map((request) => [request.url.split("/").at(-1), JSON.parse(String(request.init.body))])).toEqual([
      ["send-typing-indicator", { number: "+14155550123", from_number: "+13055550100", state: "start", max_duration_ms: 300_000 }],
      ["send-typing-indicator", { number: "+14155550123", from_number: "+13055550100", state: "stop" }],
      ["send-reaction", { from_number: "+13055550100", message_handle: "handle-in", reaction: "-👀" }],
      ["mark-read", { number: "+14155550123", from_number: "+13055550100" }],
    ]);
  });

  it("reports a line that can't show them", async () => {
    expect((await failure(sendSendblueReaction(CREDENTIALS, "handle-in", "👀", sendblue(refused(422, { status: "ERROR", error_code: "unsupported_on_this_line" })).fetch)))).toMatchObject({ kind: "permanent", status: 422 });
    expect((await failure(sendSendblueTyping(CREDENTIALS, "+14155550123", "start", sendblue(refused(503, { status: "ERROR" })).fetch)))).toMatchObject({ status: 503 });
  });
});

describe("downloading a file", () => {
  it("reads the file and its type", async () => {
    const api = sendblue(new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/heic" } }));
    const { body, mimeType } = await downloadSendblueMedia("https://cdn.example/a.heic", 10, api.fetch);
    expect([body.length, mimeType]).toEqual([3, "image/heic"]);
    await body.stream.cancel();
  });

  it("gives up on what is too large, gone or not HTTPS, and tries again otherwise", async () => {
    expect((await failure(downloadSendblueMedia("http://cdn.example/a.jpg", 10, sendblue().fetch)))).toMatchObject({ kind: "permanent" });
    expect((await failure(downloadSendblueMedia("https://cdn.example/a.jpg", 2, sendblue(new Response(new Uint8Array(3), { headers: { "content-length": "3" } })).fetch)))).toMatchObject({ kind: "permanent" });
    expect((await failure(downloadSendblueMedia("https://cdn.example/a.jpg", 10, sendblue(new Response("gone", { status: 404 })).fetch)))).toMatchObject({ kind: "permanent" });
    expect((await failure(downloadSendblueMedia("https://cdn.example/a.jpg", 10, sendblue(new Response("busy", { status: 503 })).fetch)))).toMatchObject({ kind: "retryable" });
    expect((await failure(downloadSendblueMedia("https://cdn.example/a.jpg", 10, sendblue(new TypeError("reset")).fetch)))).toMatchObject({ kind: "retryable" });
  });
});
