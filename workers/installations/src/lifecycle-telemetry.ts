import { emitTelemetry, type InstallationLifecycleEventName, type TelemetryEnvironment } from "@humansandmachines/gsv/telemetry";

/** Reports what became of a Ship under the pseudonym its activation was reported under. */
export function reportInstallationLifecycle(
  telemetry: TelemetryEnvironment | undefined,
  installationId: string,
  name: InstallationLifecycleEventName,
): boolean {
  return emitTelemetry(telemetry, { component: "accounts", installationId, event: { stream: "product", name, properties: {} } });
}
