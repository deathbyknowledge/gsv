import { describe, expect, it, vi } from "vitest";
import { handleManagedIMessageRequest, type ManagedIMessageHttpEnv } from "./managed-http";

const LINE = "+13055550100";
const SECRET = "a-webhook-secret-of-at-least-32-characters";

function makeEnv() {
  const handleWebhook = vi.fn(async () => undefined);
  const env = {
    // SAFETY: this test fake implements the only namespace operation the handler uses.
    MANAGED_IMESSAGE_PEER: { getByName: () => ({ handleWebhook }) } as ManagedIMessageHttpEnv["MANAGED_IMESSAGE_PEER"],
    SENDBLUE_WEBHOOK_SECRET: SECRET,
    SENDBLUE_FROM_NUMBER: LINE,
  } satisfies ManagedIMessageHttpEnv;
  return { env, handleWebhook };
}

const message = JSON.stringify({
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
  message_type: "message",
});

describe("managed iMessage HTTP boundary", () => {
  it("asks Sendblue to retry when the peer cannot accept the message, keeping the cause", async () => {
    const { env, handleWebhook } = makeEnv();
    handleWebhook.mockRejectedValueOnce(new Error("simulated storage failure"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await handleManagedIMessageRequest(
      new Request("https://imessage.test/webhook", { method: "POST", headers: { "sb-signing-secret": SECRET }, body: message }),
      env,
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({ ok: false, error: "Sendblue notification could not be accepted" });
    expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
      event: "inbound_backlog_rejected",
      diagnostics: { exceptionMessage: "simulated storage failure" },
    });
    warn.mockRestore();
  });
});
