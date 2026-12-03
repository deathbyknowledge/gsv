import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import {
  bindings, callsTo, contents, gatewayCalls, inbound, INSTALLATION, linked, peerState, person, plan, received, send, sendblueState, text, webhook, wrote,
} from "./fixture";

const picture = (bytes = [1, 2, 3], filename = "photo.jpg") => ({
  media: [{ type: "image" as const, mimeType: "image/jpeg", filename, size: bytes.length, body: { offset: 0, length: bytes.length } }],
  body: { stream: new Blob([new Uint8Array(bytes)]).stream(), length: bytes.length },
});

describe("iMessage delivery", () => {
  it("sends the first paragraph alone and the rest together, as plain text", async () => {
    const to = await linked();
    expect(await send(to, "**Morning.**\n\nNoon, see [the plan](https://plan.example/day).\n\n- Evening\n- Night")).toMatchObject({ ok: true, deliveryState: "sent" });
    expect(contents(await received(to.actorId)).slice(1)).toEqual([
      "Morning.",
      "Noon, see the plan https://plan.example/day .\n\n• Evening\n• Night",
    ]);
  });

  it("quotes the message answered only when the person wrote again since", async () => {
    const to = await linked();
    const first = await wrote(to.actorId, "what's the weather?");
    expect(await send(to, "Sunny.", { replyToId: first.message_handle })).toMatchObject({ ok: true });
    expect((await received(to.actorId)).at(-1)).toMatchObject({ content: "Sunny." });
    expect((await received(to.actorId)).at(-1)?.replyTo).toBeUndefined();
    await wrote(to.actorId, "and tomorrow?");
    expect(await send(to, "Rain, for the first question's day after.", { replyToId: first.message_handle })).toMatchObject({ ok: true });
    expect((await received(to.actorId)).at(-1)).toMatchObject({ replyTo: first.message_handle });
  });

  it("sends without the quote on a line that refuses quotes", async () => {
    const to = await linked();
    const first = await wrote(to.actorId, "one");
    await wrote(to.actorId, "two");
    await plan({ endpoint: "send-message", number: to.actorId, status: 400, quotes: false });
    expect(await send(to, "About one.", { replyToId: first.message_handle })).toMatchObject({ ok: true });
    expect((await received(to.actorId)).at(-1)).toMatchObject({ content: "About one." });
    expect((await received(to.actorId)).at(-1)?.replyTo).toBeUndefined();
  });

  it("writes choices and actions as lines, and hears a choice by its number", async () => {
    const to = await linked();
    expect(await send(to, "Which one?", { choices: ["Tea", "Coffee"], action: { kind: "open", label: "Open the menu", url: "https://menu.example/" } })).toMatchObject({ ok: true });
    expect(contents(await received(to.actorId)).slice(1)).toEqual(["Which one?\nOpen the menu: https://menu.example/", "1. Tea\n2. Coffee"]);
  });

  it("uploads each attachment and sends it after the words", async () => {
    const to = await linked();
    const result = await send(to, "Here it is.", picture([1, 2, 3], "IMG 1.jpg"));
    expect(result).toMatchObject({ ok: true });
    const sent = (await received(to.actorId)).slice(1);
    expect(sent.map((entry) => entry.content ?? null)).toEqual(["Here it is.", null]);
    const state = await sendblueState();
    expect(state.uploads[sent[1]!.mediaUrl!]).toEqual({ filename: "IMG-1.jpg", type: "image/jpeg", bytes: [1, 2, 3] });
    // A file without an extension gets the one its type implies, which Sendblue needs.
    expect(await send(to, "", { ...picture([4], "scan"), media: [{ type: "document", mimeType: "application/pdf", filename: "scan", size: 1, body: { offset: 0, length: 1 } }] })).toMatchObject({ ok: true });
    expect((await received(to.actorId)).at(-1)?.mediaUrl).toMatch(/-scan\.pdf$/);
  });

  it("keeps the cause when an attachment's bytes break off", async () => {
    const to = await linked();
    const broken = new ReadableStream<Uint8Array>({ pull: (controller) => controller.error(new Error("simulated body failure")) });
    const result = await send(to, "Here it is.", { ...picture([1, 2, 3]), body: { stream: broken, length: 3 } });
    expect(result).toMatchObject({ ok: false, retryable: true, error: "Could not read iMessage media body", diagnostics: { exceptionMessage: expect.any(String) } });
  });

  it("tries again later when its route can't be read just before Sendblue is called", async () => {
    const to = await linked();
    const peer = bindings.MANAGED_IMESSAGE_PEER.getByName(`managed:${to.actorId}`);
    const message = {
      deliveryId: `delivery-${crypto.randomUUID()}`, routeGeneration: to.route.generation,
      surface: { kind: "dm" as const, id: to.actorId }, actorId: to.actorId, text: "Still there?",
    };
    await runInDurableObject(peer, async (instance, state) => {
      const get = state.storage.get.bind(state.storage);
      let reads = 0;
      // The send reads its state three times before calling Sendblue; only the read in that call fails.
      const failing = vi.spyOn(state.storage, "get").mockImplementation(async (key: string) => {
        if (key === "managed_imessage_peer:v1:state" && ++reads > 3) throw new Error("storage unavailable");
        return await get(key);
      });
      try {
        expect(await instance.sendMessage(INSTALLATION, message)).toMatchObject({
          ok: false, retryable: true, diagnostics: { exceptionCause: "storage unavailable" },
        });
      } finally {
        failing.mockRestore();
      }
      expect(await instance.sendMessage(INSTALLATION, message)).toMatchObject({ ok: true });
    });
    expect(contents(await received(to.actorId)).at(-1)).toBe("Still there?");
  });

  it("sends a link to a file it holds no bytes of", async () => {
    const to = await linked();
    expect(await send(to, "The report:", { media: [{ type: "document", mimeType: "application/pdf", filename: "report.pdf", url: "https://files.example/report.pdf" }] })).toMatchObject({ ok: true });
    expect(contents(await received(to.actorId)).at(-1)).toBe("The report:\nreport.pdf: https://files.example/report.pdf");
    expect(await callsTo("upload-file")).not.toContainEqual(expect.objectContaining({ body: expect.objectContaining({ filename: "report.pdf" }) }));
  });

  it("says the person must write first before Ship sends them a file", async () => {
    const to = await linked();
    await plan({ endpoint: "send-message", number: to.actorId, status: 400, body: { status: "DECLINED", error_key: "PRE_REPLY_CONTENT_BLOCKED", error_code: 4007 } });
    expect(await send(to, "", picture())).toMatchObject({ ok: false, retryable: false, reason: "reply-required" });
  });

  it("refuses a person who opted out, and a line out of messages, for good", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const to = await linked();
      await plan({ endpoint: "send-message", number: to.actorId, status: 400, body: { status: "ERROR", error_code: 402, error_message: "OPTED_OUT", error_key: "OPTED_OUT", error_reason: "SpamRule" } });
      expect(await send(to, "hello")).toMatchObject({ ok: false, retryable: false, reason: "recipient-opted-out" });
      await plan({ endpoint: "send-message", number: to.actorId, status: 400, body: { status: "DECLINED", error_key: "LINE_DAILY_LIMIT_REACHED", error_code: 429 } });
      expect(await send(to, "hello")).toMatchObject({ ok: false, retryable: false, reason: "quota-exhausted" });
      expect(error.mock.calls.map((call) => String(call[0]))).toContainEqual(expect.stringContaining("LINE_DAILY_LIMIT_REACHED"));
    } finally {
      error.mockRestore();
    }
  });

  it("waits out a rate limit and sends once when tried again", async () => {
    const to = await linked();
    await plan({ endpoint: "send-message", number: to.actorId, status: 429, body: { status: "ERROR", error_message: "Too many requests" } });
    const deliveryId = `delivery-${crypto.randomUUID()}`;
    expect(await send(to, "Later.", { deliveryId })).toMatchObject({ ok: false, retryable: true });
    expect(await send(to, "Later.", { deliveryId })).toMatchObject({ ok: true });
    expect(await send(to, "Later.", { deliveryId })).toMatchObject({ ok: true });
    expect(contents(await received(to.actorId)).filter((content) => content === "Later.")).toHaveLength(1);
    // The retry is the same request to Sendblue.
    const keys = (await callsTo("send-message")).filter((call) => call.body.content === "Later.").map((call) => call.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it("never sends a message twice when Sendblue's answer is lost", async () => {
    const to = await linked();
    await plan({ endpoint: "send-message", number: to.actorId, status: 502, accept: true });
    const deliveryId = `delivery-${crypto.randomUUID()}`;
    expect(await send(to, "Once.", { deliveryId })).toMatchObject({ ok: true, deliveryState: "ambiguous" });
    expect(await send(to, "Once.", { deliveryId })).toMatchObject({ ok: true, deliveryState: "ambiguous" });
    expect(contents(await received(to.actorId)).filter((content) => content === "Once.")).toHaveLength(1);
  });

  it("resumes a delivery at the message that failed", async () => {
    const to = await linked();
    const deliveryId = `delivery-${crypto.randomUUID()}`;
    await plan({ endpoint: "upload-file", status: 503 });
    expect(await send(to, "With a picture.", { deliveryId, ...picture() })).toMatchObject({ ok: false, retryable: true });
    expect(await send(to, "With a picture.", { deliveryId, ...picture() })).toMatchObject({ ok: true });
    const sent = (await received(to.actorId)).slice(1);
    expect(sent.map((entry) => entry.content ?? "media")).toEqual(["With a picture.", "media"]);
    const keys = sent.map((entry) => entry.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("delivers only on the connection the Kernel addressed", async () => {
    const to = await linked();
    expect(await send({ ...to, route: { ...to.route, generation: "stale" } }, "lost")).toMatchObject({ ok: false });
    const other = person();
    expect(await send({ actorId: other, route: to.route }, "elsewhere")).toMatchObject({ ok: false });
    expect(await received(other)).toEqual([]);
    expect(contents(await received(to.actorId))).not.toContain("lost");
  });
});

describe("iMessage approvals", () => {
  async function asking(requestId: string) {
    const to = await linked();
    const runId = `run-${requestId}-${crypto.randomUUID()}`;
    const pid = "proc-approval";
    const deliveryId = `${runId}:hil:${requestId}`;
    expect(await send(to, "approve?", {
      deliveryId, processId: pid, runId,
      hil: { pid, requestId, runId, callId: "call", toolName: "Shell", syscall: "shell.exec", target: "gsv", args: { input: "date" }, purpose: "Check the time", createdAt: Date.now() },
    })).toMatchObject({ ok: true });
    const prompt = contents(await received(to.actorId)).slice(1).join("\n\n");
    expect(prompt).toContain("I need your confirmation before I can continue.");
    expect(prompt).toContain("1. Allow once\n2. Always allow\n3. Block");
    return to;
  }

  it("decides what the person answers, once, and treats a later number as conversation", async () => {
    const to = await asking("decide");
    const answer = text(to.actorId, "1");
    expect(await webhook(answer)).toBe(200);
    await vi.waitFor(async () => expect(await gatewayCalls()).toContainEqual(expect.objectContaining({
      call: "proc.hil",
      linkedContext: expect.objectContaining({ actorId: to.actorId, interactionId: answer.message_handle }),
      args: expect.objectContaining({ requestId: "decide", decision: "approve", remember: false }),
    })));
    expect((await peerState(to.actorId))?.approval).toBeUndefined();
    const later = await wrote(to.actorId, "3");
    expect((await gatewayCalls()).filter((call) => call.args?.requestId === "decide")).toHaveLength(1);
    expect(later.message_handle).toBeTruthy();
  });

  it("hears the words of an answer too", async () => {
    const to = await asking("worded");
    expect(await webhook(text(to.actorId, "always allow"))).toBe(200);
    await vi.waitFor(async () => expect(await gatewayCalls()).toContainEqual(expect.objectContaining({
      call: "proc.hil", args: expect.objectContaining({ requestId: "worded", decision: "approve", remember: true }),
    })));
  });

  it("closes the question when the person writes something else", async () => {
    const to = await asking("moved-on");
    const other = await wrote(to.actorId, "never mind, what's the time?");
    expect(await gatewayCalls()).not.toContainEqual(expect.objectContaining({ call: "proc.hil", args: expect.objectContaining({ requestId: "moved-on" }) }));
    expect((await peerState(to.actorId))?.approval).toBeUndefined();
    expect(other.message_handle).toBeTruthy();
    await wrote(to.actorId, "2");
    expect(await gatewayCalls()).not.toContainEqual(expect.objectContaining({ call: "proc.hil", args: expect.objectContaining({ requestId: "moved-on" }) }));
  });

  it("retries an answer the Kernel missed, and never passes it to Ship as words", async () => {
    const to = await asking("flaky-approval");
    const answer = text(to.actorId, "3");
    expect(await webhook(answer)).toBe(200);
    await vi.waitFor(async () => expect((await gatewayCalls()).filter((call) => call.call === "proc.hil" && call.args?.requestId === "flaky-approval")).toHaveLength(2), { timeout: 20_000 });
    expect((await gatewayCalls()).filter((call) => call.args?.requestId === "flaky-approval").at(-1)).toMatchObject({ args: { decision: "deny" } });
    expect(await inbound(answer.message_handle)).toBeUndefined();
    await vi.waitFor(async () => expect((await peerState(to.actorId))?.approval).toBeUndefined());
  });

  it("explains a request that ended", async () => {
    const to = await asking("obsolete-approval");
    expect(await webhook(text(to.actorId, "1"))).toBe(200);
    await vi.waitFor(async () => expect(contents(await received(to.actorId)).at(-1)).toContain("This request has ended"));
  });
});
