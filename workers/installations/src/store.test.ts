import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { AccountStore } from "./store";

function store(): AccountStore {
  return new AccountStore(env.INSTALLATIONS_DB, "gsv.space");
}

async function createVerifiedPrincipal(suffix: string): Promise<string> {
  const principalId = `principal_${suffix}`;
  await store().createPrincipal({
    principalId,
    email: `${suffix}@example.com`,
    displayName: suffix,
    verified: true,
  });
  return principalId;
}

describe("account directory", () => {
  it("atomically reserves a handle for a verified principal", async () => {
    const principalId = await createVerifiedPrincipal("reserve");
    const reservation = await store().reserveInstallation({
      principalId,
      operationId: "op_reserve",
      handle: "reserved-home",
    });

    expect(reservation).toMatchObject({
      ownerPrincipalId: principalId,
      handle: "reserved-home",
      canonicalOrigin: "https://reserved-home.gsv.space",
      state: "reserved",
      operationState: "reserved",
    });
    await expect(store().resolveHostname("RESERVED-HOME.GSV.SPACE.")).resolves.toMatchObject({
      found: true,
      state: "reserved",
      installationId: reservation.installationId,
    });
  });

  it("returns the same reservation when an operation is replayed", async () => {
    const principalId = await createVerifiedPrincipal("replay");
    const first = await store().reserveInstallation({
      principalId,
      operationId: "op_replay",
      handle: "replay-home",
    });
    const second = await store().reserveInstallation({
      principalId,
      operationId: "op_replay",
      handle: "replay-home",
    });

    // Only the call that reserved it created it; the replay returns the same reservation without claiming so.
    expect(first.created).toBe(true);
    expect(second).toEqual({ ...first, created: false });
  });

  it.each([0, 1])("rejects provisioning %i ms after reservation expiry without changing any state", async (offset) => {
    const principalId = await createVerifiedPrincipal(`expired_${offset}`);
    const accounts = store();
    const reservation = await accounts.reserveInstallation({
      principalId,
      operationId: `op_expired_${offset}`,
      handle: `expired-${offset}`,
    });
    if (reservation.reservationExpiresAt === null) throw new Error("Expected reservation expiry");
    const state = env.INSTALLATIONS_DB.prepare(
      `SELECT i.state, i.reservation_expires_at, h.state AS hostname_state,
              p.state AS operation_state, p.attempt, p.last_error, p.updated_at
       FROM installations i JOIN hostnames h ON h.installation_id = i.id
       JOIN provisioning_operations p ON p.installation_id = i.id
       WHERE i.id = ?`,
    ).bind(reservation.installationId);
    const before = await state.first();
    const clock = vi.spyOn(Date, "now").mockReturnValue(reservation.reservationExpiresAt + offset);
    try {
      await expect(accounts.beginProvisioning(reservation.operationId, principalId))
        .rejects.toThrow("installation could not enter provisioning");
      expect(await state.first()).toEqual(before);
      expect(await accounts.getReservationByOperation(reservation.operationId)).toEqual({ ...reservation, created: undefined });
    } finally {
      clock.mockRestore();
    }
  });

  it("admits provisioning just before reservation expiry and preserves retries after expiry", async () => {
    const principalId = await createVerifiedPrincipal("provision_expiry");
    const accounts = store();
    const reservation = await accounts.reserveInstallation({
      principalId,
      operationId: "op_provision_expiry",
      handle: "provision-expiry",
    });
    if (reservation.reservationExpiresAt === null) throw new Error("Expected reservation expiry");
    const clock = vi.spyOn(Date, "now").mockReturnValue(reservation.reservationExpiresAt - 1);
    try {
      const provisioned = await accounts.beginProvisioning(reservation.operationId, principalId);
      expect(provisioned).toMatchObject({ state: "provisioning", operationState: "provisioning" });
      await expect(accounts.resolveHostname("provision-expiry.gsv.space"))
        .resolves.toMatchObject({ found: true, state: "provisioning" });
      clock.mockReturnValue(reservation.reservationExpiresAt + 1);
      expect(await accounts.beginProvisioning(reservation.operationId, principalId)).toEqual(provisioned);
      expect(await env.INSTALLATIONS_DB.prepare(
        "SELECT attempt, updated_at FROM provisioning_operations WHERE operation_id = ?",
      ).bind(reservation.operationId).first()).toEqual({ attempt: 1, updated_at: reservation.reservationExpiresAt - 1 });
    } finally {
      clock.mockRestore();
    }
  });

  it("rejects an operation replayed with different input", async () => {
    const principalId = await createVerifiedPrincipal("replay_mismatch");
    await store().reserveInstallation({
      principalId,
      operationId: "op_replay_mismatch",
      handle: "replay-mismatch",
    });

    await expect(store().reserveInstallation({
      principalId,
      operationId: "op_replay_mismatch",
      handle: "different-handle",
    })).rejects.toThrow("operationId was already used for a different reservation");
  });

  it("lets only one principal claim a handle", async () => {
    const firstPrincipal = await createVerifiedPrincipal("race_a");
    const secondPrincipal = await createVerifiedPrincipal("race_b");
    const attempts = await Promise.allSettled([
      store().reserveInstallation({
        principalId: firstPrincipal,
        operationId: "op_race_a",
        handle: "race-home",
      }),
      store().reserveInstallation({
        principalId: secondPrincipal,
        operationId: "op_race_b",
        handle: "race-home",
      }),
    ]);

    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    const rejected = attempts.find((attempt) => attempt.status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: expect.objectContaining({ message: "handle is unavailable" }),
    });
  });

  it("does not reserve for an unverified principal", async () => {
    await store().createPrincipal({
      principalId: "principal_unverified",
      email: "unverified@example.com",
      displayName: "Unverified",
    });

    await expect(store().reserveInstallation({
      principalId: "principal_unverified",
      operationId: "op_unverified",
      handle: "unverified-home",
    })).rejects.toThrow("verified active principal is required");
    await expect(store().resolveHostname("unverified-home.gsv.space")).resolves.toEqual({
      found: false,
    });
  });

  it("keeps published product hostnames unavailable as installation handles", async () => {
    const principalId = await createVerifiedPrincipal("reserved_names");
    for (const handle of ["deploy", "docs", "install", "lexicons", "pds", "staging", "www"]) {
      await expect(store().reserveInstallation({
        principalId,
        operationId: `op_reserved_${handle}`,
        handle,
      })).rejects.toThrow("handle is reserved");
    }

    await expect(store().reserveInstallation({
      principalId,
      operationId: "op_internal_service_name",
      handle: "accounts",
    })).resolves.toMatchObject({ handle: "accounts" });
  });

  it("distinguishes unknown and retired hostnames from inactive installations", async () => {
    const principalId = await createVerifiedPrincipal("lifecycle");
    const reservation = await store().reserveInstallation({
      principalId,
      operationId: "op_lifecycle",
      handle: "lifecycle-home",
    });

    await expect(store().resolveHostname("lifecycle-home.gsv.space")).resolves.toMatchObject({
      found: true,
      state: "reserved",
    });
    await expect(store().resolveHostname("unknown.gsv.space")).resolves.toEqual({ found: false });
    await env.INSTALLATIONS_DB.prepare(
      "UPDATE hostnames SET state = 'retired' WHERE installation_id = ?",
    ).bind(reservation.installationId).run();
    await expect(store().resolveHostname("lifecycle-home.gsv.space")).resolves.toEqual({
      found: false,
    });
  });

  it("answers frozen for active and provisioning installations while the deployment is frozen, and their own state once thawed", async () => {
    const installation = async (suffix: string, state: string) => {
      const reservation = await store().reserveInstallation({
        principalId: await createVerifiedPrincipal(`frozen_${suffix}`),
        operationId: `op_frozen_${suffix}`,
        handle: `frozen-${suffix}`,
      });
      await env.INSTALLATIONS_DB.prepare("UPDATE installations SET state = ? WHERE id = ?")
        .bind(state, reservation.installationId).run();
      return reservation.installationId;
    };
    const active = await installation("active", "active");
    const provisioning = await installation("provisioning", "provisioning");
    const restricted = await installation("restricted", "restricted");

    expect(await store().deploymentFrozen()).toBe(false);
    await store().setDeploymentFrozen(true);
    await store().setDeploymentFrozen(true);
    try {
      expect(await store().deploymentFrozen()).toBe(true);
      await expect(store().resolveInstallation(active)).resolves.toMatchObject({ found: true, handle: "frozen-active", state: "frozen" });
      await expect(store().resolveHostname("frozen-active.gsv.space")).resolves.toMatchObject({ found: true, installationId: active, state: "frozen" });
      await expect(store().resolveInstallation(provisioning)).resolves.toMatchObject({ state: "frozen" });
      await expect(store().resolveInstallation(restricted)).resolves.toMatchObject({ state: "restricted" });
      await expect(env.INSTALLATIONS_DB.prepare("SELECT state FROM installations WHERE id = ?").bind(active).first())
        .resolves.toEqual({ state: "active" });
    } finally {
      await store().setDeploymentFrozen(false);
    }
    expect(await store().deploymentFrozen()).toBe(false);
    await expect(store().resolveInstallation(active)).resolves.toMatchObject({ state: "active" });
    await expect(store().resolveHostname("frozen-provisioning.gsv.space")).resolves.toMatchObject({ state: "provisioning" });
  });

  it("resolves lifecycle state by immutable installation id", async () => {
    const principalId = await createVerifiedPrincipal("lifecycle_id");
    const reservation = await store().reserveInstallation({
      principalId,
      operationId: "op_lifecycle_id",
      handle: "lifecycle-id",
    });
    await env.INSTALLATIONS_DB.prepare(
      "UPDATE installations SET state = 'restricted' WHERE id = ?",
    ).bind(reservation.installationId).run();

    await expect(
      store().resolveInstallation(reservation.installationId),
    ).resolves.toMatchObject({
      found: true,
      installationId: reservation.installationId,
      handle: "lifecycle-id",
      state: "restricted",
    });
    await expect(store().resolveInstallation("invalid id")).resolves.toEqual({
      found: false,
    });
    await expect(store().resolveInstallation("inst_unknown")).resolves.toEqual({
      found: false,
    });
  });

  it("rolls back the complete reset when its provisioning operation conflicts", async () => {
    const principalId = await createVerifiedPrincipal("reset_atomic");
    const original = await store().reserveInstallation({
      principalId,
      operationId: "op_reset_atomic_source",
      handle: "reset-atomic",
    });
    await env.INSTALLATIONS_DB.batch([
      env.INSTALLATIONS_DB.prepare(
        "UPDATE installations SET state = 'active' WHERE id = ?",
      ).bind(original.installationId),
      env.INSTALLATIONS_DB.prepare(
        "UPDATE hostnames SET state = 'active' WHERE installation_id = ?",
      ).bind(original.installationId),
      env.INSTALLATIONS_DB.prepare(
        `UPDATE provisioning_operations
         SET state = 'complete'
         WHERE operation_id = ?`,
      ).bind(original.operationId),
    ]);
    await store().reserveInstallation({
      principalId,
      operationId: "op_reset_atomic_conflict",
      handle: "reset-atomic-other",
    });

    await expect(store().resetInstallation({
      installationId: original.installationId,
      operationId: "op_reset_atomic_conflict",
      confirmHandle: original.handle,
    })).rejects.toThrow();
    await expect(store().resolveHostname("reset-atomic.gsv.space")).resolves.toMatchObject({
      found: true,
      installationId: original.installationId,
      state: "active",
    });
    await expect(store().resolveInstallation(original.installationId)).resolves.toMatchObject({
      found: true,
      handle: original.handle,
      state: "active",
    });
    await expect(env.INSTALLATIONS_DB.prepare(
      `SELECT COUNT(*) AS count
       FROM installation_reset_operations
       WHERE previous_installation_id = ?`,
    ).bind(original.installationId).first()).resolves.toEqual({ count: 0 });
  });

  it("rejects malformed hostname lookups without querying a different name", async () => {
    await expect(store().resolveHostname("")).resolves.toEqual({ found: false });
    await expect(store().resolveHostname("https://hank.gsv.space")).resolves.toEqual({
      found: false,
    });
    await expect(store().resolveHostname(`${"a".repeat(254)}.gsv.space`)).resolves.toEqual({
      found: false,
    });
  });
});
