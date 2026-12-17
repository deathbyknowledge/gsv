import { describe, expect, it, vi } from "vitest";
import { frozenWebhookResponse } from "../src/deployment-freeze";

describe("a messenger webhook during a deployment freeze", () => {
  it("asks the platform to send again while frozen, and lets the webhook through otherwise", async () => {
    const frozen = await frozenWebhookResponse({ deploymentFrozen: vi.fn(async () => true) });
    expect(frozen?.status).toBe(503);
    expect(frozen?.headers.get("retry-after")).toBe("600");
    expect(await frozen?.json()).toEqual({ ok: false, error: "Ship is moving" });
    await expect(frozenWebhookResponse({ deploymentFrozen: vi.fn(async () => false) })).resolves.toBeNull();
  });

  it("fails the webhook when Accounts cannot answer, so the platform also sends again", async () => {
    await expect(frozenWebhookResponse({ deploymentFrozen: vi.fn(async () => { throw new Error("Accounts unavailable"); }) }))
      .rejects.toThrow("Accounts unavailable");
  });
});
