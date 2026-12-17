export type InstallationState =
  | "reserved"
  | "provisioning"
  | "trialing"
  | "active"
  | "past_due"
  | "restricted"
  | "cancelled"
  | "retained"
  | "deleting"
  | "deleted";

/**
 * What Accounts answers for an installation: its recorded state, or `frozen`
 * while the whole deployment is frozen for a move. A frozen answer stands in
 * for `active` and `provisioning` without changing the recorded state, so
 * thawing restores each installation's own answer.
 */
export type InstallationDirectoryState = InstallationState | "frozen";

export type InstallationIdentity = {
  installationId: string;
  handle: string;
  canonicalOrigin: string;
};

export type InstallationDirectoryResult =
  | ({ found: true; state: InstallationDirectoryState; ownerSetupRecovery?: true } & InstallationIdentity)
  | { found: false };

/** Resolves public routing metadata to an immutable installation identity. */
export interface InstallationDirectoryService {
  resolveHostname(hostname: string): Promise<InstallationDirectoryResult>;
  resolveInstallation(
    installationId: string,
  ): Promise<InstallationDirectoryResult>;
}

/**
 * Whether the deployment is frozen for a move. Ingress that cannot name an
 * installation, such as a shared messenger webhook, asks before accepting work.
 */
export interface DeploymentFreezeService {
  deploymentFrozen(): Promise<boolean>;
}

/** @deprecated Use InstallationState; retained for independently pinned consumers. */
export type ManagedInstallationState = InstallationState;
/** @deprecated Use InstallationIdentity; retained for independently pinned consumers. */
export type ManagedInstallationIdentity = InstallationIdentity;
