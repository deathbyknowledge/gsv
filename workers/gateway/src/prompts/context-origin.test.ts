import { describe, expect, it } from "vitest";
import type { InteractionOrigin } from "@humansandmachines/gsv/protocol";
import { formatInteractionOriginForContext, formatReplyDestinationForContext } from "./context-origin";

const dm = (adapter: string): InteractionOrigin => ({
  kind: "adapter", adapter, accountId: "primary", actorId: "+14155550123", surface: { kind: "dm", id: "+14155550123" },
});

describe("message origins", () => {
  it.each([["imessage", "iMessage"], ["whatsapp", "WhatsApp"], ["telegram", "Telegram"]])("names %s as people write it", (adapter, name) => {
    expect(formatInteractionOriginForContext(dm(adapter))).toBe(`${name} direct message`);
    expect(formatReplyDestinationForContext(dm(adapter)).description).toBe(`this ${name} direct message`);
  });
});
