import { describe, expect, it } from "vitest";
import { normalizeIMessageHandle, imessageChatUrl, sendblueWebhookSecret } from "./managed-config";
import { composeIMessageParts, imessageTextMessages, uploadFilename } from "./imessage-messages";
import { maskIMessageHandle } from "./managed-peer-state";
import { imessageApprovalAnswer } from "./imessage-approval";

describe("iMessage messages", () => {
  it("sends the first paragraph alone, the rest together, and each attachment after the words", () => {
    expect(composeIMessageParts({ text: "**Hi.**\n\nOne.\n\nTwo.", media: 2, paragraphs: true })).toEqual([
      { content: "Hi." }, { content: "One.\n\nTwo." }, { media: 0 }, { media: 1 },
    ]);
    expect(composeIMessageParts({ text: "Hi.\n\nOne.", media: 0, paragraphs: false })).toEqual([{ content: "Hi.\n\nOne." }]);
    expect(composeIMessageParts({ text: "  ", media: 1, paragraphs: true })).toEqual([{ media: 0 }]);
  });

  it("splits a very long message without breaking a character", () => {
    const long = "😀".repeat(12_000);
    const pieces = imessageTextMessages(long);
    expect(pieces.join("")).toBe(long);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(18_996);
      expect(piece).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/);
    }
  });

  it("uploads a file under a name Sendblue can send", () => {
    expect(uploadFilename({ type: "image", mimeType: "image/jpeg", filename: "IMG 1.jpg" })).toBe("IMG-1.jpg");
    expect(uploadFilename({ type: "document", mimeType: "application/pdf", filename: "scan" })).toBe("scan.pdf");
    expect(uploadFilename({ type: "audio", mimeType: "audio/mpeg" })).toBe("audio.mp3");
    expect(uploadFilename({ type: "document", mimeType: "application/x-unknown", filename: "../secret" })).toBe("secret.bin");
  });
});

describe("iMessage handles and links", () => {
  it("knows a number or an Apple Account email, and nothing else", () => {
    expect(normalizeIMessageHandle(" +14155550123 ")).toBe("+14155550123");
    expect(normalizeIMessageHandle("Ana@iCloud.com")).toBe("ana@icloud.com");
    expect(normalizeIMessageHandle("4155550123")).toBeNull();
    expect(normalizeIMessageHandle("+0123")).toBeNull();
    expect(normalizeIMessageHandle("not an address")).toBeNull();
  });

  it("hides most of a handle", () => {
    expect(maskIMessageHandle("+14155550123")).toBe("+14•••••••23");
    expect(maskIMessageHandle("ana@icloud.com")).toBe("a•••@icloud.com");
  });

  it("opens Messages on the line, ready to send the link's words", () => {
    expect(imessageChatUrl("+13055550100")).toBe("sms:+13055550100");
    expect(imessageChatUrl("+13055550100", "Connect my Ship ABCD-EFGH-JKLM")).toBe("sms:+13055550100?&body=Connect%20my%20Ship%20ABCD-EFGH-JKLM");
    expect(imessageChatUrl("3055550100")).toBeUndefined();
    expect(imessageChatUrl(null)).toBeUndefined();
  });

  it("takes only a webhook secret too long to guess", () => {
    expect(sendblueWebhookSecret({ SENDBLUE_WEBHOOK_SECRET: "short" })).toBeNull();
    expect(sendblueWebhookSecret({ SENDBLUE_WEBHOOK_SECRET: "x".repeat(32) })).toBe("x".repeat(32));
  });
});

describe("iMessage approval answers", () => {
  it("hears a number or the words, and nothing else", () => {
    expect(imessageApprovalAnswer("1")).toEqual({ decision: "approve", remember: false });
    expect(imessageApprovalAnswer(" Always  allow ")).toEqual({ decision: "approve", remember: true });
    expect(imessageApprovalAnswer("3")).toEqual({ decision: "deny", remember: false });
    expect(imessageApprovalAnswer("4")).toBeNull();
    expect(imessageApprovalAnswer("yes please")).toBeNull();
  });
});
