import { describe, expect, it } from "vitest";
import { imessageNumberFromChatUrl, isMessengerChoice, messengerChat } from "./messengerChat";

describe("messenger chats", () => {
  it("reads the iMessage number from a link that opens Messages, and from nothing else", () => {
    expect(imessageNumberFromChatUrl("sms:+13055550100")).toBe("+13055550100");
    expect(imessageNumberFromChatUrl("sms:+13055550100?&body=Connect%20my%20Ship%20ABCD-EFGH-JKLM")).toBe("+13055550100");
    for (const other of [undefined, "", "+13055550100", "sms:3055550100", "sms:+13055550100,+13055550101", "https://example.test/+13055550100", "tel:+13055550100"]) {
      expect(imessageNumberFromChatUrl(other)).toBe("");
    }
  });

  it("opens the iMessage chat on a phone and names the number to write to", () => {
    const t = (key: string) => key;
    expect(messengerChat("imessage", { installUrl: "sms:+13055550100" }, undefined, t)).toMatchObject({
      url: "sms:+13055550100", destination: "+13055550100", phoneOnly: true, note: "settings.pairing.imessageOnly",
    });
    expect(messengerChat("imessage", undefined, undefined, t)).toMatchObject({ url: "", destination: "settings.pairing.shipNumber" });
  });

  it("knows which messengers connect from a link", () => {
    expect(["whatsapp", "telegram", "imessage", "slack", "discord", ""].filter(isMessengerChoice)).toEqual(["whatsapp", "telegram", "imessage"]);
  });
});
