import { describe, expect, it } from "vitest";
import { isMessengerChoice } from "./messengerChat";

describe("messenger chats", () => {
  it("knows which messengers connect from a link", () => {
    expect(["whatsapp", "telegram", "slack", "discord", ""].filter(isMessengerChoice)).toEqual(["whatsapp", "telegram"]);
  });
});
