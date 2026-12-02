import { describe, expect, it } from "vitest";
import type { JsonObject } from "../../../../packages/gsv/src/protocol/json.js";
import { normalizeSendblueWebhook, verifySendblueSecret } from "./sendblue-webhook";

const LINE = "+13055550100";
const received = (fields: JsonObject = {}) => ({
  content: "hello",
  is_outbound: false,
  status: "RECEIVED",
  message_handle: "5f6d1c2e-1111-4a2b-9c3d-000000000001",
  date_sent: "2026-12-02T10:00:00.000Z",
  from_number: "+14155550123",
  number: "+14155550123",
  to_number: LINE,
  sendblue_number: LINE,
  service: "iMessage",
  media_url: "",
  message_type: "message",
  group_id: "",
  ...fields,
});

describe("Sendblue webhook", () => {
  it("reads a message from a person by iMessage", () => {
    expect(normalizeSendblueWebhook(received(), LINE)).toEqual({
      kind: "event",
      event: {
        kind: "message",
        inbound: {
          actorId: "+14155550123",
          surfaceId: "+14155550123",
          timestamp: Date.parse("2026-12-02T10:00:00.000Z"),
          deliveryId: "5f6d1c2e-1111-4a2b-9c3d-000000000001",
          messageId: "5f6d1c2e-1111-4a2b-9c3d-000000000001",
          text: "hello",
          unsupportedContent: false,
        },
      },
    });
  });

  it("keeps an Apple Account email as the person's handle, lowercased", () => {
    const outcome = normalizeSendblueWebhook(received({ from_number: "Ana@iCloud.com", number: "Ana@iCloud.com" }), LINE);
    expect(outcome).toMatchObject({ kind: "event", event: { inbound: { actorId: "ana@icloud.com", surfaceId: "ana@icloud.com" } } });
  });

  it("sets an SMS or RCS message apart, whose sender nobody vouches for", () => {
    for (const service of ["SMS", "RCS", undefined]) {
      expect(normalizeSendblueWebhook(received({ service }), LINE)).toMatchObject({ kind: "event", event: { kind: "sms", source: { actorId: "+14155550123" } } });
    }
  });

  it("ignores other lines, groups, tapbacks and Ship's own messages, and reports a failed send", () => {
    expect(normalizeSendblueWebhook(received({ to_number: "+13055550199", sendblue_number: "+13055550199" }), LINE)).toEqual({ kind: "ignored", why: "other-line" });
    expect(normalizeSendblueWebhook(received({ group_id: "g-1", message_type: "group" }), LINE)).toEqual({ kind: "ignored", why: "group" });
    expect(normalizeSendblueWebhook(received({ is_reaction: true }), LINE)).toEqual({ kind: "ignored", why: "reaction" });
    expect(normalizeSendblueWebhook(received({ is_outbound: true, status: "DELIVERED" }), LINE)).toEqual({ kind: "ignored", why: "outbound" });
    expect(normalizeSendblueWebhook(received({ is_outbound: true, status: "ERROR", error_code: 10002 }), LINE)).toEqual({ kind: "delivery-failed", errorCode: "10002", service: "iMessage" });
    expect(normalizeSendblueWebhook({ type: "line_blocked" }, LINE)).toEqual({ kind: "ignored", why: "unknown" });
  });

  it("refuses a message that names nobody", () => {
    expect(normalizeSendblueWebhook(received({ from_number: "Ship", number: "" }), LINE)).toEqual({ kind: "invalid" });
    expect(normalizeSendblueWebhook("nonsense", LINE)).toEqual({ kind: "invalid" });
  });

  it("names a file by its address and a place by its coordinates", () => {
    const photo = normalizeSendblueWebhook(received({ content: "￼", media_url: "https://cdn.example/files/IMG_1.HEIC" }), LINE);
    expect(photo).toMatchObject({ event: { inbound: { text: "[Image]", media: { type: "image", mimeType: "image/heic", filename: "IMG_1.HEIC" } } } });
    const file = normalizeSendblueWebhook(received({ content: "", media_url: "https://cdn.example/files/notes" }), LINE);
    expect(file).toMatchObject({ event: { inbound: { text: "[File: notes]", media: { type: "document", mimeType: "application/octet-stream" } } } });
    const place = normalizeSendblueWebhook(received({ content: "", location: { latitude: 1.5, longitude: -2 } }), LINE);
    expect(place).toMatchObject({ event: { inbound: { text: "Location: 1.500000, -2.000000", unsupportedContent: false } } });
    const card = normalizeSendblueWebhook(received({ content: "", app_card: { kind: "poll" } }), LINE);
    expect(card).toMatchObject({ event: { inbound: { unsupportedContent: true } } });
    const insecure = normalizeSendblueWebhook(received({ content: "", media_url: "http://cdn.example/a.jpg" }), LINE);
    expect(insecure).toMatchObject({ event: { inbound: { text: "", unsupportedContent: true } } });
  });
});

describe("webhook secret", () => {
  it("accepts only the exact secret", async () => {
    const secret = "s".repeat(40);
    expect(await verifySendblueSecret(secret, secret)).toBe(true);
    expect(await verifySendblueSecret(`${secret}x`, secret)).toBe(false);
    expect(await verifySendblueSecret(secret.slice(1), secret)).toBe(false);
    expect(await verifySendblueSecret("", secret)).toBe(false);
    expect(await verifySendblueSecret(null, secret)).toBe(false);
  });
});
