import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { bindings, contents, inbound, linked, peerOf, received, send, text, webhook } from "./fixture";

const SPACE = "retired-imessage-fixture";

describe("iMessage installation retirement", () => {
  it("erases one space's connection, and leaves another's alone", async () => {
    const own = await linked(undefined, SPACE);
    const other = await linked(undefined, "preserved-imessage-fixture");

    await bindings.LIFECYCLE.inspectInstallationDeletion({ installationId: SPACE, resources: [] });
    const resources = [
      { kind: "adapter-installation" as const, name: SPACE, objectId: bindings.IMESSAGE_INSTALLATIONS.idFromName(SPACE).toString(), namespaceId: "1".repeat(32) },
      { kind: "adapter-peer" as const, name: `managed:${own.actorId}`, objectId: peerOf(own.actorId).id.toString(), namespaceId: "2".repeat(32) },
      { kind: "adapter-pairing" as const, name: `pair:${own.code}`, objectId: bindings.MANAGED_IMESSAGE_PAIRING.idFromName(`pair:${own.code}`).toString(), namespaceId: "3".repeat(32) },
    ];
    expect(await bindings.LIFECYCLE.inspectInstallationDeletion({ installationId: SPACE, resources })).toMatchObject({
      observations: resources.map((resource) => ({ ...resource, outcome: "identified", installationId: SPACE })),
    });
    expect(await bindings.LIFECYCLE.importInstallationDeletionInventory({ installationId: SPACE, discoverySha256: "a".repeat(64), resources })).toMatchObject({ outcome: "verified" });
    const request = { version: 1 as const, installationId: SPACE, operationId: "retire-imessage-fixture" };
    await vi.waitFor(async () => {
      await bindings.LIFECYCLE.quiesceInstallation(request);
      expect(await bindings.LIFECYCLE.eraseInstallation(request)).toMatchObject({ phase: "live-erased", pendingResources: 0, outcome: "retention-pending" });
    });

    await runInDurableObject(peerOf(own.actorId), async (instance) => {
      expect(await instance.installationDeletionStatus(request)).toMatchObject({ phase: "live-erased" });
    });
    expect(await send(own, "too late")).toMatchObject({ ok: false, retryable: false });
    expect(await send(other, "still here")).toMatchObject({ ok: true });
    // Its person is a stranger again.
    const after = text(own.actorId, "hello?");
    expect(await webhook(after)).toBe(200);
    await vi.waitFor(async () => expect(contents(await received(own.actorId)).at(-1)).toContain("To create your Ship"));
    expect(await inbound(after.message_handle)).toBeUndefined();
  });
});
