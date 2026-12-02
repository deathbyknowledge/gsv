import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import {
  createTelemetryRecord,
  emitTelemetry,
  inferenceProviderFromName,
  inferenceProviderSchema,
  integrationProviderFromName,
  integrationProviderFromUrl,
  integrationProviderSchema,
  shipPlatformFromAdapter,
  shipPlatformFromPeer,
  shipPlatformSchema,
  installationAttributedProperties,
  signupAttributionFromSlugs,
  telemetryRecordSchema,
} from "../dist/telemetry.js";

const INPUT = {
  installationId: "inst_telemetry",
  component: "gateway",
  event: {
    stream: "product",
    name: "target.connected",
    properties: { targetKind: "machine" },
  },
};

describe("telemetry contract", () => {
  it("allows only coarse owner country codes from the Gateway", () => {
    const event = { stream: "product", name: "ship.owner.connected", properties: { country: "CH" } };
    assert.equal(createTelemetryRecord({ ...INPUT, event }).event.properties.country, "CH");
    assert.throws(() => createTelemetryRecord({ ...INPUT, component: "accounts", event }));
    for (const country of ["XX", "T1", "ch", "Switzerland", "1.2.3.4", "", null]) {
      assert.throws(() => createTelemetryRecord({ ...INPUT, event: { ...event, properties: { country } } }));
    }
    for (const field of ["ip", "email", "timezone", "latitude", "longitude"]) {
      assert.throws(() => createTelemetryRecord({ ...INPUT, event: { ...event, properties: { ...event.properties, [field]: "private" } } }));
    }
  });

  it("classifies custom inference transports without exporting their names", () => {
    for (const name of ["workers-ai", "modal", "together", "prime-intellect", "gsv", "other"]) {
      assert.equal(inferenceProviderFromName(name), name);
    }
    assert.equal(inferenceProviderFromName(), "gsv");
    assert.equal(inferenceProviderFromName("private-provider-name"), "other");
    assert.equal(inferenceProviderSchema.safeParse("private-provider-name").success, false);
  });
  it("reports memory admission failures without including memory contents", () => {
    const event = {
      stream: "operational", name: "memory.review.admission.failed",
      properties: { diagnosticId: "11111111-1111-4111-8111-111111111111" },
    };
    assert.ok(telemetryRecordSchema.safeParse(createTelemetryRecord({ ...INPUT, event })).success);
    assert.throws(() => createTelemetryRecord({ ...INPUT, component: "accounts", event }));
    for (const field of ["error", "archivePath", "summary", "contents"]) {
      assert.throws(() => createTelemetryRecord({ ...INPUT, event: { ...event, properties: { ...event.properties, [field]: "private" } } }));
    }
  });
  it("reports unexpected sign-in failures by reference, without the cause or the email", () => {
    const event = {
      stream: "operational", name: "account.signin.failed",
      properties: { diagnosticId: "11111111-1111-4111-8111-111111111111", call: "redeem", errorType: "TypeError" },
    };
    assert.ok(telemetryRecordSchema.safeParse(createTelemetryRecord({ ...INPUT, event })).success);
    assert.throws(() => createTelemetryRecord({ ...INPUT, component: "accounts", event }));
    for (const extra of [{ cause: "private" }, { email: "private@example.com" }, { call: "private" }, { errorType: "private-provider-value" }]) {
      assert.throws(() => createTelemetryRecord({ ...INPUT, event: { ...event, properties: { ...event.properties, ...extra } } }));
    }
  });
  it("distinguishes an aborted delegation from a failed delegation", () => {
    for (const outcome of ["aborted", "failed"]) {
      const record = createTelemetryRecord({
        ...INPUT,
        event: { stream: "operational", name: "delegation.finished", properties: { outcome, durationMs: 123 } },
      });
      assert.equal(record.event.properties.outcome, outcome);
    }
  });

  it("reports setup recovery failures without accepting raw diagnostics", () => {
    const event = {
      stream: "operational", name: "installation.setup.failed",
      properties: { diagnosticId: "11111111-1111-4111-8111-111111111111", stage: "recovery", outcome: "failed", errorType: "TypeError", durationMs: 12 },
    };
    assert.ok(telemetryRecordSchema.safeParse(createTelemetryRecord({ ...INPUT, event })).success);
    assert.throws(() => createTelemetryRecord({ ...INPUT, component: "mail", event }));
    for (const extra of [{ cause: "private" }, { errorType: "private-provider-value" }, { diagnosticId: "private" }]) {
      assert.throws(() => createTelemetryRecord({ ...INPUT, event: { ...event, properties: { ...event.properties, ...extra } } }));
    }
  });
  it("accepts a self-service signup that Accounts couldn't activate", () => {
    const event = {
      stream: "operational", name: "installation.setup.failed",
      properties: { diagnosticId: "11111111-1111-4111-8111-111111111111", stage: "activation", outcome: "failed", errorType: "unknown", durationMs: 12 },
    };
    assert.ok(telemetryRecordSchema.safeParse(createTelemetryRecord({ ...INPUT, component: "accounts", event })).success);
  });
  it("names the setup step a failed setup stopped at, from a closed list", () => {
    const event = {
      stream: "operational", name: "installation.setup.failed",
      properties: { diagnosticId: "11111111-1111-4111-8111-111111111111", stage: "setup", step: "ensure-home-layout", outcome: "failed", errorType: "Error", durationMs: 12 },
    };
    assert.ok(telemetryRecordSchema.safeParse(createTelemetryRecord({ ...INPUT, event })).success);
    assert.throws(() => createTelemetryRecord({ ...INPUT, event: { ...event, properties: { ...event.properties, step: "ripgit apply 'alice/home'" } } }));
  });
  it("allows correlated metadata timings only from the three lookup owners", () => {
    const event = {
      stream: "operational", name: "inference.metadata.finished",
      properties: {
        lookupId: "11111111-1111-4111-8111-111111111111", outcome: "ok",
        durationMs: 250, sqlDurationMs: 0.3, queryAttempts: 2,
      },
    };
    for (const component of ["gateway", "inference", "accounts"]) {
      assert.ok(telemetryRecordSchema.safeParse(createTelemetryRecord({ ...INPUT, component, event })).success);
    }
    assert.throws(() => createTelemetryRecord({ ...INPUT, component: "mail", event }));
    for (const extra of [{ error: "private" }, { model: "private-model" }, { lookupId: "process-id" }]) {
      assert.throws(() => createTelemetryRecord({ ...INPUT, event: { ...event, properties: { ...event.properties, ...extra } } }));
    }
  });
  it("creates a strict, versioned record", () => {
    const record = createTelemetryRecord(
      INPUT,
      1_789_000_000_000,
      "11111111-1111-4111-8111-111111111111",
    );

    assert.deepEqual(record, {
      marker: "gsv.telemetry",
      version: 1,
      eventId: "11111111-1111-4111-8111-111111111111",
      occurredAt: 1_789_000_000_000,
      ...INPUT,
    });
    assert.equal(telemetryRecordSchema.safeParse(record).success, true);
    assert.equal(telemetryRecordSchema.safeParse({
      ...record,
      event: {
        ...record.event,
        properties: { ...record.event.properties, path: "/private" },
      },
    }).success, false);
  });

  it("does nothing unless the deployment explicitly enables telemetry", () => {
    const log = mock.method(console, "log", () => {});
    try {
      assert.equal(emitTelemetry({}, INPUT), false);
      assert.equal(log.mock.callCount(), 0);
      assert.equal(emitTelemetry({ GSV_TELEMETRY_ENABLED: "1" }, INPUT), true);
      assert.equal(log.mock.callCount(), 1);
    } finally {
      log.mock.restore();
    }
  });

  it("accepts bounded inference failure diagnostics without raw errors", () => {
    const failure = createTelemetryRecord({
      installationId: "inst_telemetry",
      component: "inference",
      event: {
        stream: "operational",
        name: "inference.request.finished",
        properties: {
          outcome: "failed",
          purpose: "agent",
          workload: "ipc",
          provider: "workers-ai",
          model: "@cf/example/model",
          stopReason: "error",
          durationMs: 123,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 0,
          costNanoUsd: 0,
          failureKind: "rate_limited",
          failureStage: "provider",
          retryable: true,
          providerStatusCode: 429,
        },
      },
    });

    assert.equal(telemetryRecordSchema.safeParse(failure).success, true);
    for (const provider of ["modal", "together", "gsv", "other"]) {
      assert.equal(telemetryRecordSchema.safeParse({
        ...failure, event: { ...failure.event, properties: { ...failure.event.properties, provider } },
      }).success, true);
    }
    assert.equal(telemetryRecordSchema.safeParse({
      ...failure,
      event: {
        ...failure.event,
        properties: {
          ...failure.event.properties,
          errorMessage: "private provider response",
        },
      },
    }).success, false);
  });

  it("accepts content-free failed provider attempts", () => {
    const failure = createTelemetryRecord({
      installationId: "inst_telemetry",
      component: "inference",
      event: {
        stream: "operational",
        name: "inference.provider_attempt.failed",
        properties: {
          purpose: "agent",
          workload: "interactive",
          provider: "workers-ai",
          model: "@cf/example/primary",
          attempt: 1,
          durationMs: 87,
          failureKind: "rate_limited",
          failureStage: "provider",
          retryable: true,
          providerStatusCode: 429,
        },
      },
    });

    assert.equal(telemetryRecordSchema.safeParse(failure).success, true);
    for (const provider of ["modal", "together", "other"]) {
      assert.equal(telemetryRecordSchema.safeParse({
        ...failure, event: { ...failure.event, properties: { ...failure.event.properties, provider } },
      }).success, true);
    }
    assert.equal(telemetryRecordSchema.safeParse({
      ...failure,
      event: {
        ...failure.event,
        properties: {
          ...failure.event.properties,
          errorMessage: "private provider response",
        },
      },
    }).success, false);
  });

  it("accepts bounded attempt timeout diagnostics and rejects invalid fields", () => {
    const timeout = createTelemetryRecord({
      installationId: "inst_telemetry",
      component: "inference",
      event: {
        stream: "operational",
        name: "inference.provider_attempt.failed",
        properties: {
          purpose: "agent",
          workload: "interactive",
          provider: "workers-ai",
          model: "@cf/example/primary",
          attempt: 1,
          durationMs: 90_000,
          failureKind: "timeout",
          failureStage: "provider",
          retryable: true,
          timeoutKind: "first_output",
          firstActivityMs: 50,
          lastActivityMs: 80,
          outputExposed: false,
        },
      },
    });
    assert.equal(telemetryRecordSchema.safeParse(timeout).success, true);
    for (const invalid of [
      { timeoutKind: "provider-specific detail" },
      { firstActivityMs: -1 },
      { lastActivityMs: "private data" },
      { outputExposed: "true" },
      { responseBody: "private response" },
    ]) {
      assert.equal(telemetryRecordSchema.safeParse({
        ...timeout,
        event: {
          ...timeout.event,
          properties: { ...timeout.event.properties, ...invalid },
        },
      }).success, false);
    }
  });

  it("accepts quote lookup outcomes without quoted content", () => {
    const resolved = createTelemetryRecord({
      installationId: "inst_telemetry",
      component: "gateway",
      event: {
        stream: "operational",
        name: "adapter.quote.resolved",
        properties: { adapter: "whatsapp", surface: "dm", outcome: "unmapped", durationMs: 3 },
      },
    });

    assert.equal(telemetryRecordSchema.safeParse(resolved).success, true);
    assert.equal(telemetryRecordSchema.safeParse({
      ...resolved,
      event: { ...resolved.event, properties: { ...resolved.event.properties, text: "private quote" } },
    }).success, false);
  });

  it("accepts terminal adapter route diagnostics without delivery content", () => {
    const failure = createTelemetryRecord({
      installationId: "inst_telemetry",
      component: "gateway",
      event: {
        stream: "operational",
        name: "adapter.route_delivery.failed",
        properties: {
          adapter: "telegram",
          deliveryKind: "message",
          surface: "dm",
          outcome: "failed",
          failureKind: "exhausted",
          attempts: 3,
        },
      },
    });

    assert.equal(telemetryRecordSchema.safeParse(failure).success, true);
    assert.equal(telemetryRecordSchema.safeParse({
      ...failure,
      event: {
        ...failure.event,
        properties: {
          ...failure.event.properties,
          errorMessage: "private adapter response",
        },
      },
    }).success, false);
  });
});

it("accepts service outcomes only from their owner and rejects user content", () => {
  const input = { ...INPUT, component: "search", event: { stream: "operational", name: "web_search.request.finished",
    properties: { outcome: "completed", stage: "settlement", admitted: true, durationMs: 10, resultCount: 5, costConfirmed: false } } };
  const record = createTelemetryRecord(input);
  assert.equal(telemetryRecordSchema.safeParse(record).success, true);
  assert.equal(telemetryRecordSchema.safeParse({ ...record, component: "gateway" }).success, false);
  for (const field of ["query", "results", "email", "exception"]) {
    assert.equal(telemetryRecordSchema.safeParse({ ...record, event: { ...record.event,
      properties: { ...record.event.properties, [field]: "private" } } }).success, false);
  }
});

describe("integration.connected", () => {
  it("accepts the closed kind and provider enums and rejects anything else", () => {
    const base = {
      installationId: "inst_telemetry",
      component: "gateway",
      event: {
        stream: "product",
        name: "integration.connected",
        properties: { integrationKind: "mcp", provider: "notion" },
      },
    };
    assert.equal(telemetryRecordSchema.safeParse(createTelemetryRecord(base)).success, true);
    for (const properties of [
      { integrationKind: "mcp-server", provider: "notion" },
      { integrationKind: "mcp", provider: "mcp.notion.com" },
      { integrationKind: "mcp", provider: "notion", url: "https://mcp.notion.com" },
      { integrationKind: "mcp" },
    ]) {
      assert.throws(() => createTelemetryRecord({
        ...base,
        event: { ...base.event, properties },
      }));
    }
  });

  it("classifies OAuth provider names into the allowlist", () => {
    assert.equal(integrationProviderFromName("openai-codex"), "openai-codex");
    assert.equal(integrationProviderFromName(" OpenAI_Codex "), "openai-codex");
    assert.equal(integrationProviderFromName("GitHub"), "github");
    assert.equal(integrationProviderFromName("acme-internal"), "other");
    assert.equal(integrationProviderFromName("other"), "other");
    assert.equal(integrationProviderFromName(""), "other");
  });

  it("classifies MCP server URLs by registrable domain only", () => {
    assert.equal(integrationProviderFromUrl("https://mcp.notion.com/mcp"), "notion");
    assert.equal(integrationProviderFromUrl("https://api.githubcopilot.com/mcp/"), "github");
    assert.equal(integrationProviderFromUrl("https://mcp.linear.app/sse"), "linear");
    assert.equal(integrationProviderFromUrl("https://team.atlassian.net/mcp"), "atlassian");
    assert.equal(integrationProviderFromUrl("https://notion.com.evil.example/mcp"), "other");
    assert.equal(integrationProviderFromUrl("https://mcp.example.com/mcp"), "other");
    assert.equal(integrationProviderFromUrl("http://localhost:3000/mcp"), "other");
    assert.equal(integrationProviderFromUrl("http://127.0.0.1/mcp"), "other");
    assert.equal(integrationProviderFromUrl("not a url"), "other");
  });

  it("only ever returns allowlist members", () => {
    for (const value of [
      integrationProviderFromName("https://mcp.notion.com/private/path"),
      integrationProviderFromUrl("https://user:secret@mcp.example.com/private/path"),
    ]) {
      assert.equal(integrationProviderSchema.safeParse(value).success, true);
      assert.equal(value, "other");
    }
  });
});

describe("ship.message.committed", () => {
  const committed = (properties) => telemetryRecordSchema.safeParse(createTelemetryRecord(
    {
      installationId: "inst_telemetry",
      component: "gateway",
      event: { stream: "product", name: "ship.message.committed", properties },
    },
    1_789_000_000_000,
    "11111111-1111-4111-8111-111111111111",
  ));

  it("accepts the platform breakdown and keeps it optional for rolling upgrades", () => {
    assert.equal(committed({ delivery: "client", hasMedia: false }).success, true);
    assert.equal(committed({ delivery: "client", hasMedia: false, platform: "phone" }).success, true);
    assert.equal(committed({ delivery: "adapter", hasMedia: true, platform: "telegram" }).success, true);
  });

  it("rejects platforms outside the closed allowlist", () => {
    for (const platform of ["browser", "gsv-cli-123", ""]) {
      assert.throws(() => committed({ delivery: "client", hasMedia: false, platform }));
    }
  });

  it("classifies reported peer platforms into the allowlist", () => {
    assert.equal(shipPlatformFromPeer("web"), "web");
    assert.equal(shipPlatformFromPeer(" Phone "), "phone");
    assert.equal(shipPlatformFromPeer("tablet"), "tablet");
    assert.equal(shipPlatformFromPeer("desktop"), "desktop");
    assert.equal(shipPlatformFromPeer("browser"), "web");
    assert.equal(shipPlatformFromPeer("macos"), "cli");
    assert.equal(shipPlatformFromPeer("linux"), "cli");
    assert.equal(shipPlatformFromPeer("windows"), "cli");
    assert.equal(shipPlatformFromPeer("javascript"), "other");
    assert.equal(shipPlatformFromPeer("telegram"), "other");
    assert.equal(shipPlatformFromPeer(""), "other");
    assert.equal(shipPlatformFromPeer(undefined), "other");
  });

  it("classifies adapter names into the allowlist", () => {
    assert.equal(shipPlatformFromAdapter("telegram"), "telegram");
    assert.equal(shipPlatformFromAdapter("Discord"), "discord");
    assert.equal(shipPlatformFromAdapter("slack"), "slack");
    assert.equal(shipPlatformFromAdapter("imessage"), "imessage");
    assert.equal(shipPlatformFromAdapter("whatsapp"), "other");
    assert.equal(shipPlatformFromAdapter("web"), "other");
    assert.equal(shipPlatformFromAdapter(""), "other");
  });

  it("only ever returns allowlist members", () => {
    for (const value of [
      shipPlatformFromPeer("gsv-cli-11111111-1111-4111-8111-111111111111"),
      shipPlatformFromAdapter("acme-internal"),
    ]) {
      assert.equal(shipPlatformSchema.safeParse(value).success, true);
      assert.equal(value, "other");
    }
  });
});

describe("installation lifecycle", () => {
  const record = (component, name, properties = {}) => {
    try {
      return telemetryRecordSchema.safeParse(createTelemetryRecord(
        { installationId: "inst_telemetry", component, event: { stream: "product", name, properties } },
        1_789_000_000_000,
        "11111111-1111-4111-8111-111111111111",
      ));
    } catch (error) {
      return { success: false, error };
    }
  };

  it("accepts a suspension, a reactivation and a retirement only from Accounts and with no detail", () => {
    for (const name of ["installation.restricted", "installation.unrestricted", "installation.retired"]) {
      assert.equal(record("accounts", name).success, true);
      assert.equal(record("gateway", name).success, false);
      assert.equal(record("accounts", name, { reason: "abuse" }).success, false);
    }
    assert.equal(record("accounts", "installation.deleted").success, false);
  });
});

describe("installation.attributed", () => {
  const record = (component, properties) => {
    try {
      return telemetryRecordSchema.safeParse(createTelemetryRecord(
        { installationId: "inst_telemetry", component, event: { stream: "product", name: "installation.attributed", properties } },
        1_789_000_000_000,
        "11111111-1111-4111-8111-111111111111",
      ));
    } catch (error) {
      return { success: false, error };
    }
  };

  it("accepts only the closed placement and example classes and slug-shaped campaign tags", () => {
    assert.equal(record("accounts", { origin: "direct" }).success, true);
    assert.equal(record("accounts", { origin: "website", placement: "hero", example: "tickets" }).success, true);
    assert.equal(record("accounts", { origin: "website", placement: "example", example: "other" }).success, true);
    assert.equal(record("accounts", { origin: "campaign", utmSource: "facebook", utmCampaign: "launch-nov" }).success, true);
    assert.equal(record("accounts", { origin: "invite", placement: "hero" }).success, true);
    assert.equal(record("accounts", { origin: "invite", inviter: "inst_other" }).success, false);
    assert.equal(record("accounts", { origin: "website", placement: "hero-heading" }).success, false);
    assert.equal(record("accounts", { origin: "website", placement: "hero", example: "plan-a-trip" }).success, false);
    assert.equal(record("accounts", { origin: "campaign", utmSource: "Face Book" }).success, false);
    assert.equal(record("accounts", { origin: "campaign", utmSource: "facebook", utmContent: "photo" }).success, false);
    assert.equal(record("accounts", { origin: "website", placement: "hero", visitorId: "abc" }).success, false);
    assert.equal(record("gateway", { origin: "direct" }).success, false);
  });

  it("classifies the website's link slugs into the allowlist and keeps only slug-shaped campaign tags", () => {
    assert.deepEqual(signupAttributionFromSlugs({ placement: "hero-heading" }), { placement: "hero" });
    assert.deepEqual(signupAttributionFromSlugs({ placement: "early-access" }), { placement: "final-call" });
    assert.deepEqual(signupAttributionFromSlugs({ placement: "details-tickets", example: "tickets" }), { placement: "example", example: "tickets" });
    assert.deepEqual(signupAttributionFromSlugs({ placement: "sidebar-promo", example: "plan-a-trip" }), { placement: "other", example: "other" });
    assert.deepEqual(signupAttributionFromSlugs({ placement: " HERO " }), { placement: "hero" });
    assert.deepEqual(signupAttributionFromSlugs({ utmSource: "facebook", utmCampaign: "launch" }), { utmSource: "facebook", utmCampaign: "launch" });
    assert.deepEqual(signupAttributionFromSlugs({ utmSource: "Face Book", utmCampaign: "x".repeat(33) }), {});
  });

  it("names the origin by what the link carried: placement first, then a campaign, otherwise direct", () => {
    assert.deepEqual(installationAttributedProperties(undefined), { origin: "direct" });
    assert.deepEqual(installationAttributedProperties({}), { origin: "direct" });
    assert.deepEqual(installationAttributedProperties({ utmCampaign: "launch" }), { origin: "campaign", utmCampaign: "launch" });
    assert.deepEqual(installationAttributedProperties({ placement: "hero", utmSource: "facebook" }), { origin: "website", placement: "hero", utmSource: "facebook" });
    assert.deepEqual(installationAttributedProperties({ placement: "hero" }, true), { origin: "invite", placement: "hero" });
  });
});

describe("contact invitations", () => {
  const record = (component, name, properties) => {
    try {
      return telemetryRecordSchema.safeParse(createTelemetryRecord(
        { installationId: "inst_telemetry", component, event: { stream: "product", name, properties } },
        1_789_000_000_000,
        "11111111-1111-4111-8111-111111111111",
      ));
    } catch {
      return { success: false };
    }
  };

  it("counts a signup for the inviting Ship with no content", () => {
    assert.equal(record("accounts", "contact.invite.signup", {}).success, true);
    assert.equal(record("gateway", "contact.invite.signup", {}).success, false);
    assert.equal(record("accounts", "contact.invite.signup", { invitee: "inst_new" }).success, false);
  });
});

describe("onboarding funnel events", () => {
  const record = (component, name, properties) => {
    try {
      return telemetryRecordSchema.safeParse(createTelemetryRecord(
        { installationId: "inst_telemetry", component, event: { stream: "product", name, properties } },
        1_789_000_000_000,
        "11111111-1111-4111-8111-111111111111",
      ));
    } catch {
      return { success: false };
    }
  };

  it("keeps the reply timing optional on ship.message.committed and rejects bad values", () => {
    assert.equal(record("gateway", "ship.message.committed", { delivery: "client", hasMedia: false, platform: "web" }).success, true);
    assert.equal(record("gateway", "ship.message.committed", { delivery: "client", hasMedia: false, platform: "web", replyMs: 1234 }).success, true);
    assert.equal(record("gateway", "ship.message.committed", { delivery: "client", hasMedia: false, platform: "web", replyMs: -1 }).success, false);
    assert.equal(record("gateway", "ship.message.committed", { delivery: "client", hasMedia: false, platform: "web", replyMs: 1.5 }).success, false);
  });

  it("reports the person's message by presence only", () => {
    assert.equal(record("gateway", "ship.message.received", { source: "client", platform: "phone", hasText: true, hasMedia: false }).success, true);
    assert.equal(record("gateway", "ship.message.received", { source: "adapter", platform: "telegram", hasText: false, hasMedia: true }).success, true);
    assert.equal(record("gateway", "ship.message.received", { source: "device", platform: "web", hasText: true, hasMedia: false }).success, false);
    assert.equal(record("gateway", "ship.message.received", { source: "client", platform: "web", hasText: true, hasMedia: false, text: "hi" }).success, false);
  });

  it("classifies a failed reply without any cause text", () => {
    for (const failure of ["generation", "context", "media", "no_send", "command", "delivery", "runtime", "superseded", "cancelled", "killed", "other"]) {
      assert.equal(record("gateway", "conversation.reply.failed", { outcome: "error", failure, replied: false, durationMs: 10 }).success, true);
    }
    assert.equal(record("gateway", "conversation.reply.failed", { outcome: "error", failure: "timeout", replied: false, durationMs: 10 }).success, false);
    assert.equal(record("gateway", "conversation.reply.failed", { outcome: "error", failure: "other", replied: false, durationMs: 10, error: "boom" }).success, false);
  });

  it("times the welcome from activation to delivery", () => {
    assert.equal(record("gateway", "onboarding.welcome.activated", {}).success, true);
    assert.equal(record("gateway", "onboarding.welcome.delivered", { durationMs: 54_000, delivery: "client", platform: "web" }).success, true);
    assert.equal(record("gateway", "onboarding.welcome.delivered", { durationMs: 54_000, delivery: "client" }).success, false);
  });

  it("counts the choices a Ship message offers, never their words", () => {
    const committed = { delivery: "client", hasMedia: false, platform: "web" };
    assert.equal(record("gateway", "ship.message.committed", { ...committed, choicesOffered: 3 }).success, true);
    assert.equal(record("gateway", "ship.message.committed", { ...committed, choicesOffered: 10 }).success, true);
    assert.equal(record("gateway", "ship.message.committed", { ...committed, choicesOffered: 0 }).success, false);
    assert.equal(record("gateway", "ship.message.committed", { ...committed, choicesOffered: 11 }).success, false);
    assert.equal(record("gateway", "ship.message.committed", { ...committed, choices: ["Plan my weekend"] }).success, false);
  });

  it("reports which offered choice a person's message took by position only", () => {
    const received = { source: "client", platform: "phone", hasText: true, hasMedia: false };
    // answered a message offering three choices with the second one
    assert.equal(record("gateway", "ship.message.received", { ...received, choicesOffered: 3, choiceTaken: 2 }).success, true);
    // answered it by writing something else
    assert.equal(record("gateway", "ship.message.received", { ...received, choicesOffered: 3 }).success, true);
    assert.equal(record("gateway", "ship.message.received", { ...received, choicesOffered: 3, choiceTaken: 0 }).success, false);
    assert.equal(record("gateway", "ship.message.received", { ...received, choicesOffered: 3, choiceTaken: 11 }).success, false);
    assert.equal(record("gateway", "ship.message.received", { ...received, choicesOffered: 3, choiceTaken: "Plan my weekend" }).success, false);
  });

  it("reports how the welcome ended from a closed list, with the time it took", () => {
    for (const outcome of ["connected", "messenger_declined", "declined", "cancelled", "other"]) {
      assert.equal(record("gateway", "onboarding.welcome.finished", { outcome, durationMs: 420_000 }).success, true);
    }
    assert.equal(record("gateway", "onboarding.welcome.finished", { outcome: "booked a table", durationMs: 1 }).success, false);
    assert.equal(record("gateway", "onboarding.welcome.finished", { outcome: "connected" }).success, false);
    assert.equal(record("gateway", "onboarding.welcome.finished", { outcome: "connected", durationMs: 1, resolution: { outcome: "connected" } }).success, false);
  });

  it("keeps each funnel event with its owning component", () => {
    assert.equal(record("accounts", "ship.message.received", { source: "client", platform: "web", hasText: true, hasMedia: false }).success, false);
    assert.equal(record("inference", "conversation.reply.failed", { outcome: "error", failure: "other", replied: false, durationMs: 1 }).success, false);
    assert.equal(record("accounts", "onboarding.welcome.finished", { outcome: "connected", durationMs: 1 }).success, false);
  });
});

describe("cloud browser timings", () => {
  const events = [
    { stream: "operational", name: "browser.save.finished", properties: { outcome: "saved", trigger: "handoff", durationMs: 860, sitesRead: 2, sitesKept: 60 } },
    { stream: "operational", name: "browser.start.finished", properties: { outcome: "ready", durationMs: 6500, restoreMs: 5100, sitesRestored: 61 } },
    { stream: "operational", name: "browser.handoff.finished", properties: { outcome: "completed", durationMs: 90000, inputs: 80, inputFailures: 0, inputMedianMs: 149, inputMaxMs: 192 } },
  ];

  it("accepts browser timings only from Instances and never a site or input", () => {
    for (const event of events) {
      const record = createTelemetryRecord({ ...INPUT, component: "instances", event });
      assert.equal(telemetryRecordSchema.safeParse(record).success, true);
      assert.equal(telemetryRecordSchema.safeParse({ ...record, component: "gateway" }).success, false);
      for (const field of ["origin", "url", "text", "profileId"]) {
        assert.equal(telemetryRecordSchema.safeParse({ ...record, event: { ...event, properties: { ...event.properties, [field]: "https://bank.example" } } }).success, false);
      }
    }
  });

  it("keeps outcomes and triggers closed and the counts optional", () => {
    const [save, start, handoff] = events;
    const valid = (event) => telemetryRecordSchema.safeParse({ ...createTelemetryRecord(INPUT), component: "instances", event }).success;
    assert.equal(valid({ ...save, properties: { ...save.properties, trigger: "background" } }), false);
    assert.equal(valid({ ...start, properties: { ...start.properties, outcome: "slow" } }), false);
    assert.equal(valid({ ...handoff, properties: { ...handoff.properties, inputMaxMs: -1 } }), false);
    // A save that failed before reading, a start with nothing to restore and a handoff
    // whose input counts a coordinator restart lost report no counts.
    assert.equal(valid({ ...save, properties: { outcome: "failed", trigger: "stop", durationMs: 20000 } }), true);
    assert.equal(valid({ ...start, properties: { outcome: "stopped", durationMs: 900 } }), true);
    assert.equal(valid({ ...handoff, properties: { outcome: "expired", durationMs: 900000 } }), true);
  });
});
