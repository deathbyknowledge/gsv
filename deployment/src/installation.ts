import type * as Cloudflare from "alchemy/Cloudflare";
import { configuredOriginAliases, deploymentPresentationSchema, type PublicDeploymentConfig } from "../../packages/gsv/src/services/deployment.ts";
import { operatorUpdateCatalogSchema, type OperatorUpdateCatalog } from "../../packages/gsv/src/services/operator-updates.ts";
import * as Output from "alchemy/Output";
import { operatorResourceCatalogSchema, type OperatorResourceCatalog } from "../../workers/installations/src/operator-resource-contracts.ts";
import { assertGsvPds, GsvRuntime, gsvRuntimeDependencies, type GsvRuntimeProps, type GsvRuntimeServices } from "./runtime.ts";
import { GsvDeletionDiscoveryBindings, GsvDeletionResourceBindings, gsvAdapterDeletionNamespaces, gsvPdsDeletionNamespaces, type GsvDeletionNamespace, type GsvDeletionResourceScopes } from "./deletion-bindings.ts";

export type GsvOperatorAccess = { kind: "operator" } | {
  kind: "cloudflare-access"; teamDomain: string; audience: string | Output.Output<string>;
};

export type GsvDeploymentProps = Omit<GsvRuntimeProps, "services"> & {
  domain: string;
  domainAliases?: string[];
  presentation?: Omit<PublicDeploymentConfig, "primaryDomain" | "legacyDomains">;
  operatorUpdates?: OperatorUpdateCatalog;
  adminOrigin: string;
  access: GsvOperatorAccess;
  services?: Partial<GsvRuntimeServices> & {
    /** Supplied execution owns its cleanup and physical namespaces, independently of its RPC entrypoint. */
    inferenceLifecycle?: {
      worker: Cloudflare.Workers.Worker;
      entrypoint: string;
      namespaces: readonly Pick<GsvDeletionNamespace, "className" | "kind">[];
    };
    webSearchLifecycle?: {
      worker: Cloudflare.Workers.Worker;
      entrypoint: string;
      namespaces: readonly { className: string; kind: "web-search-installation" }[];
    };
    instancesLifecycle?: {
      worker: Cloudflare.Workers.Worker;
      entrypoint: string;
      namespaces: readonly { className: string; kind: "instance-installation" | "instance-computer" }[];
    };
  };
  /** Explicit current and historical operator inventory, including BYOK providers; known-sink checks do not discover that history. */
  deletion?: { operatorResources: OperatorResourceCatalog };
  installations: {
    workerName: string;
    databaseName: string;
    workerBundle: string;
    migrationsDirectory: string;
    ownerIdentity?: { issuer: string; clientId: string; clientSecret?: Cloudflare.Workers.WorkerBindingProps[string] };
    /** Accounts sends owner codes independently of installation-scoped mail. The operator owns the verified sender and stable secret. */
    ownerEmail?: { from: string; replyTo?: string; allowedRecipients?: string[]; authSecret: Cloudflare.Workers.WorkerBindingProps[string] };
    ownerSignupOrigin?: string;
    ownerSignupOriginAliases?: string[];
    openRegistration?: boolean;
    ownerOriginAliases?: string[];
  };
  inference: {
    workerName: string;
    workerBundle: string;
    defaultProvider: string;
    defaultModel: string;
    monthlyRequests: number;
    monthlyOutputTokens: number;
    imageModel?: string;
    monthlyImageTokens?: number;
    maxOutputTokens: number;
    maxDurationMs: number;
    apiKey?: Cloudflare.Workers.WorkerBindingProps[string];
    baseUrl?: string;
  };
  /** Omit when the operator overlay already owns DNS/routes. */
  routing?: { zoneId: string };
};

/** The shared multi-installation composition. Supplied operator services keep their identity. */
export const GsvDeployment = (props: GsvDeploymentProps, dependencies = gsvRuntimeDependencies) => {
  const { Cloudflare, Effect, retain } = dependencies;
  return Effect.gen(function* () {
  if (props.deletion && (props.services?.installationDirectory || props.services?.inferenceExecution || props.services?.mailOutbound || props.services?.webSearch || props.services?.instances)) {
    throw new Error("An adopted operator composition must supply its complete resource inventory through GsvDeletionResourceBindings");
  }
  if (Boolean(props.services?.inferenceExecution) !== Boolean(props.services?.inferenceLifecycle)) {
    throw new Error("Supplied inference execution requires its owned lifecycle and namespace inventory");
  }
  if (props.services?.inferenceLifecycle && (!props.services.inferenceLifecycle.entrypoint.trim()
    || props.services.inferenceLifecycle.namespaces.some((namespace) => !namespace.className.trim()
      || !["inference-executor", "inference-installation"].includes(namespace.kind)))) {
    throw new Error("Supplied inference lifecycle requires valid inference namespace ownership");
  }
  const webSearchLifecycle = props.services?.webSearchLifecycle;
  if (Boolean(props.services?.webSearch) !== Boolean(webSearchLifecycle)) {
    throw new Error("Supplied web search requires its owned lifecycle and namespace inventory");
  }
  if (webSearchLifecycle && (!webSearchLifecycle.entrypoint.trim()
    || webSearchLifecycle.namespaces.some((namespace) => !namespace.className.trim()
      || namespace.kind !== "web-search-installation"))) {
    throw new Error("Supplied web search lifecycle requires valid search namespace ownership");
  }
  const instancesLifecycle = props.services?.instancesLifecycle;
  if (Boolean(props.services?.instances) !== Boolean(instancesLifecycle)) throw new Error("Supplied instances require their owned lifecycle and namespace inventory");
  if (instancesLifecycle && (!instancesLifecycle.entrypoint.trim()
    || ["instance-installation", "instance-computer"].some(kind => !instancesLifecycle.namespaces.some(namespace => namespace.kind === kind))
    || new Set(instancesLifecycle.namespaces.map(namespace => namespace.className.trim())).size !== instancesLifecycle.namespaces.length
    || instancesLifecycle.namespaces.some(namespace => !namespace.className.trim()
      || !["instance-installation", "instance-computer"].includes(namespace.kind)))) {
    throw new Error("Supplied instances lifecycle requires valid instance namespace ownership");
  }
  const domain = new URL(`https://${props.domain}`);
  const admin = new URL(props.adminOrigin);
  if (domain.hostname !== props.domain || domain.pathname !== "/" || admin.origin !== props.adminOrigin
    || admin.protocol !== "https:" || !admin.hostname.endsWith(`.${props.domain}`)) {
    throw new Error("Deployment requires a base domain and an HTTPS administration origin below it");
  }
  if (props.pds) {
    assertGsvPds(props.pds);
    // Accounts reserves the pds handle, so no Ship can claim the PDS's hostname.
    if (props.routing && new URL(props.pds.origin).hostname !== `pds.${props.domain}`) {
      throw new Error("When the deployment owns routing, the PDS must be at pds.<domain>");
    }
    // Accounts routes one label below each domain to a Ship, except the reserved lexicons handle.
    const handle = props.pds.lexiconHandle;
    if (handle && [props.domain, ...props.domainAliases ?? []].some((domain) => handle.endsWith(`.${domain}`)
      && !handle.slice(0, -domain.length - 1).includes(".") && handle !== `lexicons.${domain}`)) {
      throw new Error("A lexicon handle one label below the deployment's domain must be lexicons.<domain>");
    }
  }
  const signup = props.installations.ownerSignupOrigin ? new URL(props.installations.ownerSignupOrigin) : undefined;
  if (signup && (signup.origin !== props.installations.ownerSignupOrigin || signup.protocol !== "https:"
    || (props.routing && !signup.hostname.endsWith(`.${props.domain}`)))) {
    throw new Error("Signup requires an HTTPS origin below the base domain when deployment owns routing");
  }
  let accessAudience: string | Output.Output<string> = "";
  if (props.access.kind === "cloudflare-access") {
    const { audience, teamDomain } = props.access;
    if ((!Output.isOutput(audience) && !audience.trim())
      || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(teamDomain)) {
      throw new Error("Cloudflare Access requires an explicit team origin and audience");
    }
    accessAudience = !Output.isOutput(audience) ? audience : audience.pipe(Output.map((value) => {
      if (!value.trim()) throw new Error("Cloudflare Access requires an explicit team origin and audience");
      return value;
    }));
  }
  if (!props.services?.inferenceExecution) {
    if ([props.inference.monthlyRequests, props.inference.monthlyOutputTokens, props.inference.monthlyImageTokens ?? 0]
      .some((value) => !Number.isSafeInteger(value) || value < 0)) {
      throw new Error("Public inference monthly quotas must be non-negative safe integers");
    }
    if ([props.inference.maxOutputTokens, props.inference.maxDurationMs]
      .some((value) => !Number.isSafeInteger(value) || value <= 0)) {
      throw new Error("Public inference per-request limits must be positive safe integers");
    }
  }
  const catalog = props.deletion ? operatorResourceCatalogSchema.parse(props.deletion.operatorResources) : undefined;
  const requireResource = (source: OperatorResourceCatalog[number]["source"], namespace: string) => {
    if (catalog && !catalog.some((resource) => resource.source === source && resource.namespace === namespace)) {
      throw new Error(`Deletion catalog does not cover a configured ${source} scope`);
    }
  };
  if (catalog) {
    const observability = props.observability;
    const persistRuntimeLogs = observability
      ? ((observability.logs?.enabled ?? observability.enabled) && observability.logs?.persist !== false)
        || (observability.traces?.enabled === true && observability.traces.persist !== false)
      : true;
    if (persistRuntimeLogs) {
      // GsvRuntime disables gateway persistence for its default tail-consumer setup; ripgit keeps its own default.
      if (observability || !props.telemetry) requireResource("cloudflare-workers-logs", props.names.gateway);
      requireResource("cloudflare-workers-logs", props.names.ripgit);
      // The PDS's logs persist as the Gateway's do.
      if (props.pds && (observability || !props.telemetry)) requireResource("cloudflare-workers-logs", props.pds.workerName);
    }
    // The public executor always exposes native Workers AI, whose text transport uses the account's `default` AI Gateway.
    requireResource("provider", "workers-ai");
    requireResource("ai-gateway", "default");
    const provider = props.inference.defaultProvider.trim().toLowerCase();
    if (provider !== "workers-ai" && provider !== "workersai") {
      requireResource("provider", props.inference.baseUrl ?? props.inference.defaultProvider);
    }
  }
  const compatibility = props.compatibility ?? { date: "2026-09-01", flags: ["nodejs_compat" as const] };
  const publicConfiguration = JSON.stringify(deploymentPresentationSchema.parse({
    ...props.presentation, primaryDomain: props.domain, legacyDomains: props.domainAliases ?? [],
  }));
  const ownerOriginAliases = JSON.stringify(props.installations.ownerOriginAliases ?? []);
  configuredOriginAliases(ownerOriginAliases);
  const ownerSignupOriginAliases = JSON.stringify(props.installations.ownerSignupOriginAliases ?? []);
  configuredOriginAliases(ownerSignupOriginAliases);
  const observability = { enabled: true, logs: { enabled: true, invocationLogs: false, persist: false }, traces: { enabled: false } };
  let directory = props.services?.installationDirectory;
  let database: Cloudflare.D1.Database | undefined;
  if (!directory) {
    // This branch creates a fresh public directory. Existing operator D1 is
    // supplied through its already-adopted directory Worker, never replayed here.
    database = yield* Cloudflare.D1.Database(`${props.logicalPrefix}InstallationsDatabase`, {
      name: props.installations.databaseName,
      migrations: { dir: props.installations.migrationsDirectory, table: "installation_migrations" },
    }).pipe(retain(props.allowResourceDeletion !== true));
    const bindings: Cloudflare.Workers.WorkerBindingProps = {
      INSTALLATIONS_DB: database, ENVIRONMENT: "production", GSV_BASE_DOMAIN: props.domain,
      GSV_DOMAIN_ALIASES: JSON.stringify(props.domainAliases ?? []), GSV_PUBLIC_CONFIG: publicConfiguration,
      GSV_ADMIN_ORIGIN: props.adminOrigin, GSV_OPERATOR_ACCESS_MODE: props.access.kind === "operator" ? "operator" : "access",
      GSV_ADMIN_ACCESS_TEAM_DOMAIN: props.access.kind === "cloudflare-access" ? props.access.teamDomain : "",
      GSV_ADMIN_ACCESS_AUD: accessAudience,
      GSV_OWNER_OIDC_ISSUER: props.installations.ownerIdentity?.issuer ?? "",
      GSV_OWNER_OIDC_CLIENT_ID: props.installations.ownerIdentity?.clientId ?? "",
      GSV_OWNER_SIGNUP_ORIGIN: props.installations.ownerSignupOrigin ?? "",
      GSV_OWNER_SIGNUP_ORIGIN_ALIASES: ownerSignupOriginAliases,
      GSV_SIGNUP_ENABLED: props.installations.openRegistration ? "true" : "false",
      GSV_OWNER_ORIGIN_ALIASES: ownerOriginAliases,
    };
    if (props.installations.ownerIdentity?.clientSecret) bindings.GSV_OWNER_OIDC_CLIENT_SECRET = props.installations.ownerIdentity.clientSecret;
    if (props.installations.ownerEmail) {
      const owner = props.installations.ownerEmail;
      bindings.OWNER_EMAIL = Cloudflare.Email.SendEmail("OWNER_EMAIL", {
        allowedSenderAddresses: [owner.from], allowedDestinationAddresses: owner.allowedRecipients,
      });
      bindings.GSV_OWNER_EMAIL_FROM = owner.from;
      if (owner.replyTo) bindings.GSV_OWNER_EMAIL_REPLY_TO = owner.replyTo;
      bindings.GSV_OWNER_AUTH_SECRET = owner.authSecret;
    }
    if (props.telemetry) bindings.GSV_TELEMETRY_ENABLED = "1";
    directory = yield* Cloudflare.Worker(`${props.logicalPrefix}Installations`, {
      name: props.installations.workerName, main: props.installations.workerBundle, bundle: false,
      crons: ["* * * * *"],
      compatibility, workersDev: false, observability,
      tailConsumers: props.telemetry ? [...props.telemetry.tailConsumers] : undefined, env: bindings,
      assets: { directory: props.paths.webAssets, htmlHandling: "none", notFoundHandling: "none", runWorkerFirst: true },
    }).pipe(retain(props.allowResourceDeletion !== true));
  }
  let inference = props.services?.inferenceExecution;
  let inferenceWorker: Cloudflare.Workers.Worker | undefined;
  if (!inference) {
    const bindings: Cloudflare.Workers.WorkerBindingProps = {
      INSTALLATION_DIRECTORY: directory,
      AI: Cloudflare.Workers.AI(),
      INFERENCE_EXECUTORS: Cloudflare.DurableObject("INFERENCE_EXECUTORS", { className: "InferenceExecutor" }),
      INFERENCE_DEFAULT_PROVIDER: props.inference.defaultProvider, INFERENCE_DEFAULT_MODEL: props.inference.defaultModel,
      INFERENCE_MONTHLY_REQUESTS: props.inference.monthlyRequests,
      INFERENCE_MONTHLY_OUTPUT_TOKENS: props.inference.monthlyOutputTokens,
      INFERENCE_MAX_OUTPUT_TOKENS: props.inference.maxOutputTokens, INFERENCE_MAX_DURATION_MS: props.inference.maxDurationMs,
    };
    if (props.inference.imageModel) bindings.INFERENCE_DEFAULT_IMAGE_MODEL = props.inference.imageModel;
    if (props.inference.monthlyImageTokens !== undefined) bindings.INFERENCE_MONTHLY_IMAGE_TOKENS = props.inference.monthlyImageTokens;
    if (props.inference.apiKey) bindings.INFERENCE_API_KEY = props.inference.apiKey;
    if (props.inference.baseUrl) bindings.INFERENCE_BASE_URL = props.inference.baseUrl;
    inferenceWorker = yield* Cloudflare.Worker(`${props.logicalPrefix}Inference`, {
      name: props.inference.workerName, main: props.inference.workerBundle, bundle: false,
      compatibility: { ...compatibility, flags: [...compatibility.flags, "enable_nodejs_os_module"] }, workersDev: false, observability,
      tailConsumers: props.telemetry ? [...props.telemetry.tailConsumers] : undefined, env: bindings,
    }).pipe(retain(props.allowResourceDeletion !== true));
    inference = inferenceWorker;
  }
  const extraBindings: Cloudflare.Workers.WorkerBindingProps = { GSV_PUBLIC_CONFIG: publicConfiguration };
  if (props.operatorUpdates) extraBindings.GSV_OPERATOR_UPDATES = JSON.stringify(operatorUpdateCatalogSchema.parse(props.operatorUpdates));
  if (props.installations.ownerEmail) {
    // The Gateway also derives password and setup recovery from this; the signup hostname serves only signup.
    extraBindings.GSV_OWNER_SIGNUP_URL = new URL("/owner/signup/?resume=1", props.adminOrigin).href;
  }
  Object.assign(extraBindings, props.services?.extraBindings);
  const runtime = yield* GsvRuntime({ ...props, compatibility,
    services: { ...props.services, installationDirectory: directory, inferenceExecution: inference,
      extraBindings } }, dependencies);
  const inferenceLifecycle = props.services?.inferenceLifecycle ?? {
    worker: inferenceWorker!, entrypoint: "InferenceLifecycleEntrypoint",
    namespaces: [{ className: "InferenceExecutor", kind: "inference-executor" as const }],
  };
  yield* directory.bind(`${props.logicalPrefix}DirectoryInferenceDeletionBinding`, {
    bindings: [{ type: "service", name: "DELETION_OWNER_INFERENCE", service: inferenceLifecycle.worker.workerName,
      entrypoint: inferenceLifecycle.entrypoint, props: { authority: "installation-deletion" } }],
  });
  if (webSearchLifecycle) {
    yield* directory.bind(`${props.logicalPrefix}DirectoryWebSearchDeletionBinding`, {
      bindings: [{ type: "service", name: "DELETION_OWNER_WEB_SEARCH", service: webSearchLifecycle.worker.workerName,
        entrypoint: webSearchLifecycle.entrypoint, props: { authority: "installation-deletion" } }],
    });
  }
  if (instancesLifecycle) {
    yield* directory.bind(`${props.logicalPrefix}DirectoryInstancesDeletionBinding`, {
      bindings: [{ type: "service", name: "DELETION_OWNER_INSTANCES", service: instancesLifecycle.worker.workerName,
        entrypoint: instancesLifecycle.entrypoint, props: { authority: "installation-deletion" } }],
    });
  }
  yield* GsvDeletionDiscoveryBindings(`${props.logicalPrefix}DirectoryDeletionDiscoveryBinding`, directory, [
    { ownerId: "gateway", worker: runtime.gateway, className: "Kernel", kind: "kernel" },
    { ownerId: "gateway", worker: runtime.gateway, className: "Process", kind: "process" },
    { ownerId: "gateway", worker: runtime.gateway, className: "Conversation", kind: "conversation" },
    { ownerId: "gateway", worker: runtime.ripgit, className: "Repository", kind: "ripgit" },
    ...inferenceLifecycle.namespaces.map((namespace) => ({ ...namespace, ownerId: "inference", worker: inferenceLifecycle.worker })),
    ...(webSearchLifecycle?.namespaces.map((namespace) => ({ ...namespace, ownerId: "web-search", worker: webSearchLifecycle.worker })) ?? []),
    ...(instancesLifecycle?.namespaces.map(namespace => ({ ...namespace, ownerId: "instances", worker: instancesLifecycle.worker })) ?? []),
    ...gsvAdapterDeletionNamespaces(props.services?.adapters ?? []),
    ...(runtime.pds ? gsvPdsDeletionNamespaces(runtime.pds) : []),
  ]);
  if (catalog && database) {
    const adapters = props.services?.adapters ?? [];
    const scopes = Output.all(database.databaseId, ...adapters.map((adapter) => adapter.worker.workerName))
      .pipe(Output.map(([databaseId, ...adapterNames]): GsvDeletionResourceScopes => {
        // Supplied adapter Workers own their observability; their persisted-log scope must be explicitly declared.
        for (const name of adapterNames) requireResource("cloudflare-workers-logs", name);
        const scopes: GsvDeletionResourceScopes = { accounts: [{ kind: "d1", namespace: databaseId }],
          gateway: [{ kind: "r2", namespace: props.names.storageBucket }], inference: [],
          ...Object.fromEntries(adapters.map((adapter) => [adapter.id, []])),
        };
        if (props.pds) scopes.pds = [{ kind: "r2", namespace: props.pds.bucketName }];
        return scopes;
      }));
    yield* GsvDeletionResourceBindings(`${props.logicalPrefix}DirectoryDeletionResourcesBinding`, directory, scopes, catalog);
  }
  if (props.routing) {
    yield* Cloudflare.DNS.Record(`${props.logicalPrefix}WildcardDns`, {
      zoneId: props.routing.zoneId, name: `*.${props.domain}`, type: "AAAA", content: "100::", proxied: true,
    }).pipe(retain(props.allowResourceDeletion !== true));
    yield* Cloudflare.Workers.WorkerRoute(`${props.logicalPrefix}InstallationsRoute`, {
      zoneId: props.routing.zoneId, pattern: `${admin.hostname}/*`, script: directory.workerName,
    }).pipe(retain(props.allowResourceDeletion !== true));
    if (signup && signup.hostname !== admin.hostname) {
      yield* Cloudflare.Workers.WorkerRoute(`${props.logicalPrefix}InstallationsSignupRoute`, {
        zoneId: props.routing.zoneId, pattern: `${signup.hostname}/*`, script: directory.workerName,
      }).pipe(retain(props.allowResourceDeletion !== true));
    }
    if (runtime.pds) {
      yield* Cloudflare.Workers.WorkerRoute(`${props.logicalPrefix}PdsRoute`, {
        zoneId: props.routing.zoneId, pattern: `pds.${props.domain}/*`, script: runtime.pds.workerName,
      }).pipe(retain(props.allowResourceDeletion !== true));
    }
    yield* Cloudflare.Workers.WorkerRoute(`${props.logicalPrefix}GatewayRoute`, {
      zoneId: props.routing.zoneId, pattern: `*.${props.domain}/*`, script: runtime.gateway.workerName,
    }).pipe(retain(props.allowResourceDeletion !== true));
  }
  return { ...runtime, directory, database, inference: inferenceWorker ?? inference };
  });
};
