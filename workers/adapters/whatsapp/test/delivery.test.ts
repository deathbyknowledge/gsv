import { env, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { DeliveryLedger, fingerprintOutboundDelivery } from "../../shared/src/delivery-ledger";
import { binaryBodyFromOwnedBytes } from "../../shared/src/media-body";
import type { ManagedWhatsAppPeerEnv } from "../src/managed-peer";
import type { ManagedWhatsAppPeerState } from "../src/managed-peer-state";

// SAFETY: the managed test configuration binds these Workers and namespaces.
const bindings = env as ManagedWhatsAppPeerEnv & { WHATSAPP_API: Fetcher };
const stateKey = "managed_whatsapp_peer:v1:state";
type GraphMessage = {
  kind: string;
  body: {
    to?: string; type?: string; text?: { body?: string };
    interactive?: {
      type: string; body: { text: string };
      action: {
        name?: string; parameters?: { display_text: string; url: string };
        buttons?: Array<{ type: string; reply: { id: string; title: string } }>;
        button?: string; sections?: Array<{ rows: Array<{ id: string; title: string }> }>;
      };
    };
    template?: { components: Array<{ type: string; parameters: Array<{ text?: string }> }> };
  };
};

async function seed(actorId: string, closed = false) {
  const peer = bindings.MANAGED_WHATSAPP_PEER.getByName(`managed:${actorId}`);
  const route = {
    installationId: "installation_delivery", localUid: 1000, generation: "delivery-generation",
    canonicalOrigin: "https://delivery.gsv.test", linkedAt: Date.now(),
  };
  await runInDurableObject(peer, async (_instance, state) => {
    await state.storage.put(stateKey, {
      version: 1, actorId, surfaceId: actorId, activeRoute: route,
      lastInboundAt: Date.now() - (closed ? 25 * 60 * 60 * 1000 : 1_000),
    } satisfies ManagedWhatsAppPeerState);
  });
  const message = {
    deliveryId: `delivery-${actorId}`, routeGeneration: route.generation,
    surface: { kind: "dm" as const, id: actorId }, actorId, text: "A delivery receipt",
  };
  return { peer, route, message };
}

async function messages(actorId: string): Promise<GraphMessage[]> {
  const records = await (await bindings.WHATSAPP_API.fetch("https://graph.test/records")).json<GraphMessage[]>();
  return records.filter((record) => record.kind === "message" && record.body.to === actorId);
}

it("keeps the cause when the delivery ledger can't claim a send", async () => {
  const { peer, route, message } = await seed("346902111180");
  await runInDurableObject(peer, async (instance) => {
    // SAFETY: inject a storage failure at the instance's private ledger boundary.
    const claim = vi.spyOn(instance["deliveries"], "claim").mockRejectedValueOnce(new Error("storage unavailable"));
    try {
      expect(await instance.sendMessage(route.installationId, message)).toMatchObject({
        ok: false, retryable: true, diagnostics: { exceptionMessage: "storage unavailable" },
      });
    } finally {
      claim.mockRestore();
    }
  });
});

it.each([undefined, 0, 1, 2])("resumes the original paragraph partition after an update (format: %s)", async (formatVersion) => {
  const actorId = `3469021111${formatVersion ?? 9}`;
  const { peer, route, message } = await seed(actorId);
  const paragraphs = ["a".repeat(200), "b".repeat(200), "c".repeat(200)];
  message.text = paragraphs.join("\n\n");
  await runInDurableObject(peer, async (_instance, state) => {
    const ledger = new DeliveryLedger(state.storage);
    const claim = await ledger.claim(message.deliveryId, await fingerprintOutboundDelivery(message));
    if (!claim.claimed) throw new Error("Expected a fresh receipt");
    await ledger.recordProgress(message.deliveryId, claim.attemptId, { sent: 1, messageId: "accepted-prefix", formatVersion });
    await ledger.releaseRetryable(message.deliveryId, claim.attemptId);
  });
  using result = await peer.sendMessage(route.installationId, message);
  expect(result).toMatchObject({ ok: true, messageId: "accepted-prefix" });
  const remaining = formatVersion === 1 ? paragraphs.slice(1)
    : formatVersion === 2 ? [paragraphs.slice(1).join("\n\n")]
    : paragraphs.slice(2);
  expect((await messages(actorId)).map((record) => record.body.text?.body)).toEqual(remaining);
});

async function partiallySent(actorId: string) {
  const fixture = await seed(actorId);
  const { peer, route, message } = fixture;
  const first = "a".repeat(400);
  const second = `throttle-second-part ${"b".repeat(400)}`;
  message.text = `${first}\n\n${second}`;
  await bindings.WHATSAPP_API.fetch("https://graph.test/throttle", { method: "POST", body: "throttle-second-part" });
  try {
    using initial = await peer.sendMessage(route.installationId, message);
    expect(initial).toMatchObject({ ok: false, retryable: true });
  } finally {
    await bindings.WHATSAPP_API.fetch("https://graph.test/throttle", { method: "POST", body: "" });
  }
  expect((await messages(actorId)).map((record) => record.body.text?.body)).toEqual([first]);
  return { ...fixture, first, second };
}

it.each([
  ["recordProgress", false, "34690201111", false],
  ["succeed", false, "34690202222", false],
  ["succeed", true, "34690203333", false],
  ["recordProgress", false, "34690205555", true],
  ["succeed", true, "34690206666", true],
] as const)("keeps an accepted send ambiguous when %s fails (template: %s, actor: %s, marker fails: %s)", async (method, closed, actorId, markerFails) => {
  const { peer, route, message } = await seed(actorId, closed);
  await runInDurableObject(peer, async (instance, state) => {
    // SAFETY: inject a storage failure at the instance's private ledger boundary.
    const ledger = instance["deliveries"];
    const failure = vi.spyOn(ledger, method).mockRejectedValueOnce(new Error("storage unavailable"));
    const markerFailure = markerFails ? vi.spyOn(ledger, "failAmbiguous").mockRejectedValueOnce(new Error("still unavailable")) : undefined;
    try {
      expect(await instance.sendMessage(route.installationId, message)).toMatchObject({ ok: false, ambiguous: true });
      expect(await state.storage.get(`outbound_delivery:v1:record:${message.deliveryId}`)).toMatchObject({ state: markerFails ? "attempting" : "ambiguous" });
    } finally {
      failure.mockRestore();
      markerFailure?.mockRestore();
    }
  });
  using repeated = await peer.sendMessage(route.installationId, message);
  expect(repeated).toMatchObject({ ok: false, ambiguous: true });
  expect(await messages(actorId)).toHaveLength(1);
});

it("does not template an already partially sent delivery after the window closes", async () => {
  const actorId = "34690204444";
  const { peer, route, message } = await partiallySent(actorId);
  await runInDurableObject(peer, async (_instance, state) => {
    const current = (await state.storage.get<ManagedWhatsAppPeerState>(stateKey))!;
    await state.storage.put(stateKey, { ...current, lastInboundAt: Date.now() - 25 * 60 * 60 * 1000 });
  });
  using retried = await peer.sendMessage(route.installationId, message);
  expect(retried).toMatchObject({ ok: false, error: expect.stringContaining("window is closed") });
  expect(await messages(actorId)).toHaveLength(1);
  await runInDurableObject(peer, async (_instance, state) => {
    expect((await state.storage.list({ prefix: "managed_whatsapp_peer:v1:held:" })).size).toBe(0);
  });
});

it("leaves a refused template with the Kernel for retry after the window reopens", async () => {
  const actorId = "34690214446";
  const { peer, route, message } = await seed(actorId, true);
  await runInDurableObject(peer, async (instance, state) => {
    const fetcher = instance["whatsAppFetch"];
    instance["whatsAppFetch"] = () => async () => Response.json(
      { error: { message: "Too many requests", code: 130429 } }, { status: 429 },
    );
    try {
      expect(await instance.sendMessage(route.installationId, message)).toMatchObject({ ok: false, retryable: true });
    } finally {
      instance["whatsAppFetch"] = fetcher;
    }
    const current = (await state.storage.get<ManagedWhatsAppPeerState>(stateKey))!;
    await state.storage.put(stateKey, { ...current, lastInboundAt: Date.now() });
  });
  expect(await messages(actorId)).toEqual([]);
  using retried = await peer.sendMessage(route.installationId, message);
  expect(retried).toMatchObject({ ok: true });
  expect((await messages(actorId)).map((record) => record.body.text?.body)).toEqual([message.text]);
});

it("retries an unsent suffix after a local failure before the next provider call", async () => {
  const actorId = "34690207777";
  const { peer, route, message, first, second } = await partiallySent(actorId);
  await runInDurableObject(peer, async (instance, state) => {
    const read = instance["requireState"];
    instance["requireState"] = async () => {
      const receipt = await state.storage.get<{ state: string }>(`outbound_delivery:v1:record:${message.deliveryId}`);
      if (receipt?.state === "attempting") throw new Error("state read temporarily unavailable");
      return await read.call(instance);
    };
    try {
      expect(await instance.sendMessage(route.installationId, message)).toMatchObject({ ok: false, retryable: true });
      expect(await state.storage.get(`outbound_delivery:v1:record:${message.deliveryId}`)).toMatchObject({ state: "retryable", progress: { sent: 1 } });
    } finally {
      instance["requireState"] = read;
    }
  });
  expect(await messages(actorId)).toHaveLength(1);
  using retried = await peer.sendMessage(route.installationId, message);
  expect(retried).toMatchObject({ ok: true });
  expect((await messages(actorId)).map((record) => record.body.text?.body)).toEqual([first, second]);
});

it.each([false, true])("does not dispatch after the route changes during preparation (template: %s)", async (closed) => {
  const actorId = closed ? "34690208888" : "34690209999";
  const { peer, route, message } = await seed(actorId, closed);
  await runInDurableObject(peer, async (instance, state) => {
    const relink = async () => {
      const current = (await state.storage.get<ManagedWhatsAppPeerState>(stateKey))!;
      await state.storage.put(stateKey, { ...current, activeRoute: { ...route, generation: "new-generation" } });
    };
    const factory = instance["whatsAppFetch"];
    instance["whatsAppFetch"] = (...args) => {
      const fetcher = factory.apply(instance, args);
      return async (input, init) => { await relink(); return await fetcher(input, init); };
    };
    try {
      expect(await instance.sendMessage(route.installationId, message)).toMatchObject({
        ok: false, error: "WhatsApp route changed before delivery",
      });
    } finally {
      instance["whatsAppFetch"] = factory;
    }
  });
  expect(await messages(actorId)).toEqual([]);
});

it("rechecks the route between uploading media and sending it", async () => {
  const actorId = "34690210000";
  const { peer, route, message } = await seed(actorId);
  await runInDurableObject(peer, async (instance, state) => {
    const factory = instance["whatsAppFetch"];
    instance["whatsAppFetch"] = (...args) => {
      const fetcher = factory.apply(instance, args);
      return async (input, init) => {
        const response = await fetcher(input, init);
        if (String(input).endsWith("/media")) {
          const current = (await state.storage.get<ManagedWhatsAppPeerState>(stateKey))!;
          await state.storage.put(stateKey, { ...current, activeRoute: { ...route, generation: "new-generation" } });
        }
        return response;
      };
    };
    try {
      expect(await instance.sendMessage(route.installationId, {
        ...message,
        media: [{ type: "image", mimeType: "image/png", filename: "test.png", size: 4, body: { offset: 0, length: 4 } }],
      }, binaryBodyFromOwnedBytes(new Uint8Array([1, 2, 3, 4])))).toMatchObject({
        ok: false, error: "WhatsApp route changed before delivery",
      });
    } finally {
      instance["whatsAppFetch"] = factory;
    }
  });
  expect(await messages(actorId)).toEqual([]);
});


it("preserves Meta failure diagnostics when replaying a terminal delivery receipt", async () => {
  const { peer, route, message } = await seed("34690219999");
  message.text = "graph rejects this";
  using first = await peer.sendMessage(route.installationId, message);
  expect(first).toMatchObject({ ok: false, diagnostics: {
    exceptionName: "ManagedWhatsAppDeliveryError", errorCode: "131026",
    providerStatusCode: 400, exceptionMessage: expect.stringContaining("rejected"),
  } });
  using replay = await peer.sendMessage(route.installationId, message);
  expect(replay).toEqual(first);
});

it("accepts the maximum delivery id without deriving a second replay id", async () => {
  const { peer, route, message } = await seed("34690220000", true);
  message.deliveryId = "x".repeat(200);
  using sent = await peer.sendMessage(route.installationId, message);
  expect(sent).toMatchObject({ ok: true, messageId: expect.any(String) });
  using duplicate = await peer.sendMessage(route.installationId, message);
  expect(duplicate).toMatchObject({ ...sent, deduplicated: true });
  expect(await messages(message.actorId)).toHaveLength(1);
});

it("rejects out-of-window media explicitly and consumes its body", async () => {
  const { peer, route, message } = await seed("34690221111", true);
  const withImage = { ...message, media: [{ type: "image" as const, mimeType: "image/png", size: 4, body: { offset: 0, length: 4 } }] };
  using result = await peer.sendMessage(route.installationId, withImage, binaryBodyFromOwnedBytes(new Uint8Array([1, 2, 3, 4])));
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("cannot deliver attachments"), reason: "attachments-need-reply" });
  expect(await messages(message.actorId)).toEqual([]);
  // A replay of the same delivery gives the same reason.
  using replay = await peer.sendMessage(route.installationId, withImage, binaryBodyFromOwnedBytes(new Uint8Array([1, 2, 3, 4])));
  expect(replay).toMatchObject({ ok: false, reason: "attachments-need-reply" });
});

it("reports disabled templates instead of claiming a delivery", async () => {
  const { peer, route, message } = await seed("34690222222", true);
  await runInDurableObject(peer, async (instance) => {
    const previous = instance["env"].WHATSAPP_TEMPLATE_NAME;
    instance["env"].WHATSAPP_TEMPLATE_NAME = "";
    try {
      expect(await instance.sendMessage(route.installationId, message)).toMatchObject({
        ok: false, error: expect.stringContaining("no template is configured"),
      });
    } finally {
      instance["env"].WHATSAPP_TEMPLATE_NAME = previous;
    }
  });
  expect(await messages(message.actorId)).toEqual([]);
});

it("puts an action to open on a link button inside the window, and its link in the text otherwise", async () => {
  const action = { kind: "open" as const, label: "Open in People", url: "https://ada.ship.space/people?contact=contact%3Abo" };
  const open = await seed("34690217771");
  using button = await open.peer.sendMessage(open.route.installationId, { ...open.message, text: "💬 Bo: are we still on?", action });
  expect(button).toMatchObject({ ok: true });
  expect((await messages("34690217771")).map((record) => record.body)).toMatchObject([{
    to: "34690217771", type: "interactive",
    interactive: { type: "cta_url", body: { text: "💬 Bo: are we still on?" }, action: { name: "cta_url", parameters: { display_text: "Open in People", url: action.url } } },
  }]);

  const local = await seed("34690217772");
  using text = await local.peer.sendMessage(local.route.installationId, {
    ...local.message, text: "💬 Bo: are we still on?", action: { ...action, url: "http://localhost:8787/people" },
  });
  expect(text).toMatchObject({ ok: true });
  expect((await messages("34690217772")).map((record) => record.body.text?.body)).toEqual(["💬 Bo: are we still on?\nOpen in People: http://localhost:8787/people"]);

  const closed = await seed("34690217773", true);
  using template = await closed.peer.sendMessage(closed.route.installationId, { ...closed.message, text: "💬 Bo: are we still on?", action });
  expect(template).toMatchObject({ ok: true });
  const [sent] = await messages("34690217773");
  expect(sent?.body.template?.components[0]?.parameters[0]?.text).toBe(`💬 Bo: are we still on? · Open in People: ${action.url}`);
});

it("offers choices as reply buttons or a list that fits them word for word, and as a numbered list otherwise", async () => {
  const question = "Mornings or nights?";
  const buttons = await seed("34690218881");
  using buttoned = await buttons.peer.sendMessage(buttons.route.installationId, {
    ...buttons.message, text: `Nice to meet you.\n\n${question}`, choices: ["Morning person", "Night owl"],
  });
  expect(buttoned).toMatchObject({ ok: true });
  expect((await messages("34690218881")).map((record) => record.body)).toMatchObject([
    { type: "text", text: { body: "Nice to meet you." } },
    { type: "interactive", interactive: { type: "button", body: { text: question }, action: { buttons: [
      { type: "reply", reply: { id: "gsvc:1", title: "Morning person" } },
      { type: "reply", reply: { id: "gsvc:2", title: "Night owl" } },
    ] } } },
  ]);

  const week = ["Meetings", "Email", "Errands", "Admin", "Mostly email and Slack"];
  const list = await seed("34690218882");
  using listed = await list.peer.sendMessage(list.route.installationId, { ...list.message, text: "What eats your week?", choices: week });
  expect(listed).toMatchObject({ ok: true });
  expect((await messages("34690218882")).map((record) => record.body)).toMatchObject([{
    type: "interactive",
    interactive: { type: "list", body: { text: "What eats your week?" }, action: {
      button: "Choose one",
      sections: [{ rows: week.map((title, index) => ({ id: `gsvc:${index + 1}`, title })) }],
    } },
  }]);

  const long = await seed("34690218883");
  using written = await long.peer.sendMessage(long.route.installationId, {
    ...long.message, text: question, choices: ["Morning person", "Night owl, unless there is a deadline"],
  });
  expect(written).toMatchObject({ ok: true });
  expect((await messages("34690218883")).map((record) => record.body.text?.body)).toEqual([
    question, "1. Morning person\n2. Night owl, unless there is a deadline",
  ]);

  const wordy = await seed("34690218885");
  const context = "word ".repeat(220).trim();
  using fitted = await wordy.peer.sendMessage(wordy.route.installationId, {
    ...wordy.message, text: `${context} ${question}`, choices: ["Morning person", "Night owl"],
  });
  expect(fitted).toMatchObject({ ok: true });
  const [lead, interactive] = await messages("34690218885");
  expect(interactive?.body.interactive?.type).toBe("button");
  expect([...interactive!.body.interactive!.body.text].length).toBeLessThanOrEqual(1024);
  expect(`${lead?.body.text?.body} ${interactive?.body.interactive?.body.text}`).toBe(`${context} ${question}`);

  const closed = await seed("34690218884", true);
  using template = await closed.peer.sendMessage(closed.route.installationId, {
    ...closed.message, text: question, choices: ["Morning person", "Night owl"],
  });
  expect(template).toMatchObject({ ok: true });
  const [sent] = await messages("34690218884");
  expect(sent?.body.template?.components[0]?.parameters[0]?.text).toBe(`${question} · 1. Morning person · 2. Night owl`);
});

it.each([
  ["an open window", "96711111111", false],
  ["a template", "96722222222", true],
  ["a user ID", "YE.13491208655302741918", false],
] as const)("sends nothing to a country the operator does not serve (%s)", async (_kind, actorId, closed) => {
  const { peer, route, message } = await seed(actorId, closed);
  using result = await peer.sendMessage(route.installationId, message);
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("country") });
  expect(result).not.toMatchObject({ retryable: true });
  expect(result).not.toMatchObject({ ambiguous: true });
  expect(await messages(actorId)).toEqual([]);
});
