import type { DeploymentFreezeService } from "../../../../packages/gsv/src/services/directory.js";

/** A hint only: each platform keeps its own schedule for sending again. */
const FROZEN_RETRY_AFTER_SECONDS = 600;

/**
 * While the deployment is frozen for a move, a messenger webhook answers 503,
 * so its platform keeps the update and sends it again; after the move, that
 * reaches the deployment that then serves its Ship. A lookup that fails fails
 * the webhook, which the platform also sends again.
 */
export async function frozenWebhookResponse(accounts: DeploymentFreezeService): Promise<Response | null> {
  if (!await accounts.deploymentFrozen()) return null;
  return Response.json(
    { ok: false, error: "Ship is moving" },
    { status: 503, headers: { "Retry-After": String(FROZEN_RETRY_AFTER_SECONDS) } },
  );
}
