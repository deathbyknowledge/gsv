import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { telemetryRecordSchema, type TelemetryEnvironment } from "@humansandmachines/gsv/telemetry";
import { AccountStore } from "../store";
import { InstallationOnboardingStore } from "../onboarding";
import { InstallationAdminService } from "./service";

afterEach(() => {
  vi.restoreAllMocks();
});

function stack(telemetry?: TelemetryEnvironment) {
  const accounts = new AccountStore(env.INSTALLATIONS_DB, "example.com");
  const onboarding = new InstallationOnboardingStore(env.INSTALLATIONS_DB, accounts);
  const service = new InstallationAdminService(env.INSTALLATIONS_DB, accounts, onboarding,
    { id: "principal_lifecycle_operator", email: "operator@gsv.invalid", displayName: "Operator" }, {}, undefined, telemetry);
  return { service, onboarding };
}

async function activeShip({ service, onboarding }: ReturnType<typeof stack>, handle: string): Promise<string> {
  const created = await service.create({ operationId: `operation_${crypto.randomUUID()}`, handle });
  const installationId = created.installation.installationId;
  const authorized = await onboarding.authorize({ installationId, token: new URL(created.onboarding.onboardingUrl).hash.slice(1) });
  if (!authorized.ok) throw new Error("Expected valid onboarding");
  await onboarding.complete({ installationId, claimId: authorized.claimId });
  return installationId;
}

/** The lifecycle records Accounts wrote for the tail consumer, as the installation and event name. */
function lifecycleRecords() {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  return () => log.mock.calls.flatMap(([value]) => {
    const record = telemetryRecordSchema.safeParse(value);
    return record.success && record.data.event.stream === "product" && record.data.event.name.startsWith("installation.")
      ? [{ installationId: record.data.installationId, component: record.data.component, event: record.data.event }] : [];
  });
}

const reported = (installationId: string, name: string) =>
  ({ installationId, component: "accounts", event: { stream: "product", name, properties: {} } });

describe("reporting what became of an activated Ship", () => {
  it("reports a suspension and a reactivation once each, and nothing for a repeated change", async () => {
    const ships = stack({ GSV_TELEMETRY_ENABLED: "1" });
    const installationId = await activeShip(ships, "lifecycle-suspended");
    const records = lifecycleRecords();

    await ships.service.setInstallationState(installationId, "restricted");
    await ships.service.setInstallationState(installationId, "restricted");
    await ships.service.setInstallationState(installationId, "active");
    await ships.service.setInstallationState(installationId, "active");

    expect(records()).toEqual([
      reported(installationId, "installation.restricted"),
      reported(installationId, "installation.unrestricted"),
    ]);
  });

  it("reports the Ship a reset replaces as retired", async () => {
    const ships = stack({ GSV_TELEMETRY_ENABLED: "1" });
    const installationId = await activeShip(ships, "lifecycle-reset");
    const records = lifecycleRecords();

    const input = { operationId: `operation_${crypto.randomUUID()}`, confirmHandle: "lifecycle-reset" };
    const reset = await ships.service.resetInstallation(installationId, input);
    const repeated = await ships.service.resetInstallation(installationId, input);

    expect(reset.installation.installationId).not.toBe(installationId);
    expect(repeated.installation.installationId).toBe(reset.installation.installationId);
    expect(records()).toEqual([reported(installationId, "installation.retired")]);
  });

  it("reports one suspension when two requests make the same change at once", async () => {
    const ships = stack({ GSV_TELEMETRY_ENABLED: "1" });
    const installationId = await activeShip(ships, "lifecycle-raced");
    const records = lifecycleRecords();

    await Promise.all([
      ships.service.setInstallationState(installationId, "restricted"),
      ships.service.setInstallationState(installationId, "restricted"),
    ]);

    expect(records()).toEqual([reported(installationId, "installation.restricted")]);
  });

  it("reports nothing when the deployment has telemetry off", async () => {
    const ships = stack();
    const installationId = await activeShip(ships, "lifecycle-quiet");
    const records = lifecycleRecords();

    await ships.service.setInstallationState(installationId, "restricted");

    expect(records()).toEqual([]);
  });
});
