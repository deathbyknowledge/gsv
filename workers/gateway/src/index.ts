import { WorkerEntrypoint } from "cloudflare:workers";
import type {
  AdapterInstallationContext,
  GatewayAdapterInterface,
} from "./adapter-interface";
import type {
  AdapterLinkedPeerContext,
  BinaryBody,
  ManagedInboundMailAccepted,
  ManagedInboundMailCompletion,
  ManagedInboundMailMetadata,
  ManagedAdapterGatewayService,
  ManagedTelegramGatewayService,
  ManagedOutboundMailClaimOutcome,
  ManagedOutboundMailCompletion,
  ManagedOutboundMailLookup,
  ManagedOutboundMailReference,
  UnlinkManagedTelegramIdentityInput,
  UnlinkManagedTelegramIdentityResult,
  UnlinkManagedAdapterIdentityInput,
  UnlinkManagedAdapterIdentityResult,
} from "@humansandmachines/gsv/protocol";
import type { MailGatewayService } from "@humansandmachines/gsv/services/mail";
import type { AdapterGatewayService, RedeemAdapterPairingInput, RedeemAdapterPairingResult } from "@humansandmachines/gsv/services/adapters";
import {
  adapterGatewayFrameSchema,
  adapterInstallationContextSchema,
  adapterLinkedPeerContextSchema,
  binaryBodySchema,
  cancelBinaryBody,
} from "@humansandmachines/gsv/protocol";
import type { Frame, FrameError } from "./protocol/frames";
import { ATPROTO_DID_PATH, serveAtprotoDid } from "./atproto-did";
import { buildOAuthClientMetadata } from "./oauth-http";
import {
  createPublicAssetFileSystem,
  matchPublicAssetPath,
  servePublicAssetRequest,
} from "./public-assets";
import { isWebSocketRequest } from "./shared/utils";
import {
  forgetInstallationRoute,
  getKernelByInstallationId,
  InstallationMoving,
  InstallationRouteUnavailable,
  resolveInstallationRoute,
} from "./installation/routing";
import {
  parseInstallationId,
} from "./installation/identity";
import { managedInstallationWorkGate } from "./installation/lifecycle";
import { createInstallationStorage } from "./installation/storage";
import { createInstallationRipgit } from "./installation/ripgit";
import { buildGitProxyRequest, getBasicAuth, matchGitPath, publicGitResponse } from "./git";
import * as z from "zod/mini";
import type { ServicePeerProfile } from "./kernel/peer";
import { isShipXrpcPath } from "./kernel/ships/xrpc";
import { matchPublicProfilePath, servePublicProfileHome, servePublicProfileRequest } from "./public-profiles";
import { limitShipCalls } from "./ship-call-limit";
import type { GatewayEnv } from "./runtime-env";
import { DEPLOYMENT_PRESENTATION_PATH, deploymentPresentation, deploymentPresentationScript } from "@humansandmachines/gsv/services/deployment";
import { matchHookPath, receiveHook } from "./event-hooks";

export { Kernel } from "./kernel/do";
export { Process } from "./process/do";
export { Conversation } from "./conversation/do";
export { GatewayLifecycleEntrypoint } from "./installation/deletion-entrypoint";
export { GatewayRecoveryEntrypoint } from "./installation/recovery-entrypoint";
export { InstancesGatewayEntrypoint } from "./installation/instances-entrypoint";
export { OperatorGatewayEntrypoint } from "./installation/operator-entrypoint";

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ status: "healthy" });
    }

    const publicAssetMatch = matchPublicAssetPath(url.pathname);
    const gitMatch = matchGitPath(request);
    const websocketRequest = url.pathname === "/ws" && isWebSocketRequest(request);
    // Ship-to-Ship calls reach only an existing Ship; they never provision one.
    const federationPath = isShipXrpcPath(url.pathname);
    const profilePath = matchPublicProfilePath(url.pathname);
    const hookPath = matchHookPath(request);
    const browserAssetRequest = (
      request.method === "GET" || request.method === "HEAD"
    )
      && !publicAssetMatch
      && !gitMatch
      && url.pathname !== "/ws"
      && url.pathname !== "/oauth/callback"
      && url.pathname !== "/.well-known/oauth-client/gsv.json"
      && url.pathname !== ATPROTO_DID_PATH
      && !federationPath
      && !profilePath;

    // A public read may take a route Accounts gave in the last minute; a connection, git, a Ship's call or a sign-in callback asks again.
    const publicRead = (request.method === "GET" || request.method === "HEAD")
      && !websocketRequest
      && !gitMatch
      && !federationPath
      && url.pathname !== "/oauth/callback";
    let route;
    try {
      route = await resolveInstallationRoute(request, {
        allowProvisioning: websocketRequest || browserAssetRequest,
        cached: publicRead,
      });
    } catch (error) {
      if (error instanceof InstallationMoving) return shipMovingResponse(request);
      if (!(error instanceof InstallationRouteUnavailable)) throw error;
      return new Response(error.message, { status: 503, headers: { "retry-after": "5", "cache-control": "no-store" } });
    }
    if (!route) {
      return new Response("Not Found", { status: 404 });
    }

    if (url.pathname === DEPLOYMENT_PRESENTATION_PATH && request.method === "GET") {
      return Response.json(deploymentPresentation(env.GSV_PUBLIC_CONFIG), {
        headers: { "cache-control": "no-store" },
      });
    }

    if (url.pathname === "/.well-known/oauth-client/gsv.json" && request.method === "GET") {
      return Response.json(buildOAuthClientMetadata(route.identity.canonicalOrigin), {
        headers: {
          "cache-control": "no-store",
          "access-control-allow-origin": "*",
        },
      });
    }

    if (url.pathname === ATPROTO_DID_PATH) {
      return serveAtprotoDid(request, env.PDS, route.identity.installationId);
    }

    if (publicAssetMatch) {
      const storage = createInstallationStorage(env.STORAGE, route.identity.installationId);
      const fs = createPublicAssetFileSystem({ STORAGE: storage });
      return servePublicAssetRequest(request, fs, publicAssetMatch);
    }
    // A flood of calls to a Ship stops here, before it reaches the Kernel.
    const shipCallsLimited = (federationPath || hookPath) && await limitShipCalls(request, env.SHIP_CALLS, route.identity.installationId);
    if (shipCallsLimited) return shipCallsLimited;
    const kernelDO = await getKernelByInstallationId(
      env.KERNEL,
      route.identity.installationId,
    );

    try {
      // look into this method
      await kernelDO.ensureInstallationIdentity(route.identity);
    } catch {
      // A retired or replaced Kernel refuses here; the next request asks Accounts for the hostname again.
      forgetInstallationRoute(request);
      console.error("[Gateway] Kernel installation identity check failed");
      return new Response("Installation unavailable", { status: 503 });
    }

    if (hookPath) return receiveHook(request, hookPath, kernelDO);

    const { primaryDomain } = deploymentPresentation(env.GSV_PUBLIC_CONFIG);
    const homeOrigin = primaryDomain ? `https://${primaryDomain}` : undefined;
    if (profilePath) {
      return servePublicProfileRequest(request, profilePath, {
        page: () => kernelDO.getPublicProfile(),
        avatar: () => kernelDO.getPublicProfileAvatar(),
      }, homeOrigin);
    }

    if (federationPath) {
      return kernelDO.fetch(request);
    }

    if (url.pathname === "/oauth/callback" && request.method === "GET") {
      return kernelDO.fetch(request);
    }

    if (websocketRequest) {
      return kernelDO.fetch(request);
    }

    if (gitMatch) {
      // Internal and unknown method/path combinations have no public caller.
      if (gitMatch.access === "refuse") {
        return new Response("Not Found", { status: 404 });
      }
      const basicAuth = getBasicAuth(request);
      const authorized = await kernelDO.authorizeGitHttp({
        owner: gitMatch.owner,
        repo: gitMatch.repo,
        write: gitMatch.access === "write",
        username: basicAuth?.username,
        credential: basicAuth?.credential,
        address: request.headers.get("CF-Connecting-IP"),
      });
      if (!authorized.ok) {
        if (authorized.status === 401) {
          return new Response(authorized.message, {
            status: 401,
            headers: { "WWW-Authenticate": 'Basic realm="gsv"' },
          });
        }
        return new Response(authorized.message, {
          status: authorized.status,
          headers: authorized.retryAfterSeconds === undefined ? undefined : { "Retry-After": String(authorized.retryAfterSeconds) },
        });
      }

      return publicGitResponse(await createInstallationRipgit(
        env.RIPGIT,
        route.identity.installationId,
      ).fetch(
        await buildGitProxyRequest(request, gitMatch, authorized.username),
      ));
    }

    if (request.method === "GET" || request.method === "HEAD") {
      // The Ship's address is its public profile when it has one; the app lives at its own paths.
      const home = url.pathname === "/" ? await servePublicProfileHome(request, { page: () => kernelDO.getPublicProfile() }, homeOrigin) : null;
      return home ?? withPublicDeploymentConfig(await env.ASSETS.fetch(request), env);
    }
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<GatewayEnv>;

const SHIP_MOVING_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Your Ship is moving</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; font: 16px/1.5 system-ui, sans-serif; color: #1c1c1c; background: #f7f6f3; }
  main { padding: 2rem; text-align: center; }
  h1 { margin: 0 0 0.5rem; font-size: 1.5rem; font-weight: 600; }
  p { margin: 0; color: #5c5c5c; }
  @media (prefers-color-scheme: dark) { body { color: #ededed; background: #161616; } p { color: #a3a3a3; } }
</style>
</head>
<body><main><h1>Your Ship is moving</h1><p>It will be back here soon.</p></main></body>
</html>
`;

/** A frozen Ship's host answers every request "try later": a page for a browser, the plain reason for anything else. */
function shipMovingResponse(request: Request): Response {
  const headers = { "retry-after": "300", "cache-control": "no-store" };
  const page = (request.method === "GET" || request.method === "HEAD")
    && (request.headers.get("accept") ?? "").includes("text/html");
  if (!page) return new Response("Your Ship is moving", { status: 503, headers });
  return new Response(request.method === "HEAD" ? null : SHIP_MOVING_PAGE, {
    status: 503,
    headers: { ...headers, "content-type": "text/html; charset=utf-8" },
  });
}

function withPublicDeploymentConfig(response: Response, env: GatewayEnv): Response {
  if (!response.headers.get("content-type")?.includes("text/html")) return response;
  const script = deploymentPresentationScript(deploymentPresentation(env.GSV_PUBLIC_CONFIG));
  const headers = new Headers(response.headers);
  headers.delete("etag");
  headers.delete("content-length");
  headers.set("cache-control", "no-store");
  return new HTMLRewriter().on("head", { element(element) { element.prepend(script, { html: true }); } })
    .transform(new Response(response.body, { status: response.status, statusText: response.statusText, headers }));
}

const ADAPTER_SERVICE_CALLS = [
  "adapter.inbound",
  "adapter.state.update",
] as const;
const adapterServicePeerProfileSchema = z.object({
  id: z.string().check(
    z.minLength(1),
    z.maxLength(64),
    z.regex(/^[a-z][a-z0-9-]*$/),
  ),
  calls: z.array(z.enum(ADAPTER_SERVICE_CALLS)).check(
    z.minLength(1),
    z.maxLength(ADAPTER_SERVICE_CALLS.length),
  ),
});

export class AdapterGatewayEntrypoint
  extends WorkerEntrypoint<GatewayEnv, ServicePeerProfile>
  implements GatewayAdapterInterface, ManagedAdapterGatewayService, AdapterGatewayService
{
  async serviceFrame(
    inputInstallation: AdapterInstallationContext,
    inputFrame: Frame,
  ): Promise<Frame | null> {
    try {
      const installation = adapterInstallationContextSchema.parse(inputInstallation);
      const frame = requireAdapterServiceFrame(inputFrame);
      return await routeAdapterServiceFrame(
        this.env,
        installation,
        this.resolveServicePeerProfile(),
        frame,
      );
    } catch (error) {
      await cancelBinaryBody(
        adapterServiceFrameBody(inputFrame),
        "Gateway service request failed",
      );
      console.error("[AdapterGatewayEntrypoint] serviceFrame failed:", error);
      return null;
    }
  }

  async linkedPeerFrame(
    inputInstallation: AdapterInstallationContext,
    inputContext: AdapterLinkedPeerContext,
    inputFrame: Frame,
  ): Promise<Frame | null> {
    let installation: AdapterInstallationContext;
    let context: AdapterLinkedPeerContext;
    let frame: Frame;
    try {
      installation = adapterInstallationContextSchema.parse(inputInstallation);
      context = adapterLinkedPeerContextSchema.parse(inputContext);
      frame = requireAdapterServiceFrame(inputFrame);
    } catch (error) {
      return await failLinkedPeerFrame(inputFrame, error, {
        code: 403,
        message: "Linked adapter request was rejected",
        retryable: false,
      });
    }
    try {
      return await routeAdapterLinkedPeerFrame(
        this.env,
        installation,
        this.resolveServicePeerProfile(),
        context,
        frame,
      );
    } catch (error) {
      // The Kernel answers its own refusals with error frames. A thrown failure
      // is transport or service trouble, so the adapter keeps the person's choice and retries.
      return await failLinkedPeerFrame(inputFrame, error, {
        code: 503,
        message: "Linked adapter request failed",
        retryable: true,
      });
    }
  }

  async unlinkManagedAdapterIdentity(
    installation: AdapterInstallationContext,
    input: UnlinkManagedAdapterIdentityInput,
  ): Promise<UnlinkManagedAdapterIdentityResult> {
    const directory = this.env.INSTALLATION_DIRECTORY;
    if (!directory) throw new Error("Managed adapter pairing is not enabled");
    const installationId = resolveAdapterInstallationId(this.env, installation);
    const resolved = await directory.resolveInstallation(installationId);
    if (!resolved.found || resolved.installationId !== installationId) {
      return { removed: false };
    }
    const kernel = await getKernelByInstallationId(this.env.KERNEL, installationId);
    return await kernel.unlinkManagedAdapterIdentity(
      this.resolveServicePeerProfile().id,
      input,
    );
  }

  async unlinkAdapterIdentity(
    installation: AdapterInstallationContext,
    input: UnlinkManagedAdapterIdentityInput,
  ): Promise<UnlinkManagedAdapterIdentityResult> {
    return await this.unlinkManagedAdapterIdentity(installation, input);
  }

  /** The installation comes from the adapter's record of the code, and the Kernel checks it minted that code. */
  async redeemAdapterPairing(
    installation: AdapterInstallationContext,
    input: RedeemAdapterPairingInput,
  ): Promise<RedeemAdapterPairingResult> {
    const directory = this.env.INSTALLATION_DIRECTORY;
    if (!directory) throw new Error("Managed adapter pairing is not enabled");
    const installationId = resolveAdapterInstallationId(this.env, installation);
    const resolved = await directory.resolveInstallation(installationId);
    if (!resolved.found || resolved.installationId !== installationId) {
      return { paired: false, reason: "unavailable", message: "This link expired or was already used" };
    }
    const kernel = await getKernelByInstallationId(this.env.KERNEL, installationId);
    return await kernel.redeemAdapterPairing(this.resolveServicePeerProfile().id, input);
  }

  private resolveServicePeerProfile(): ServicePeerProfile {
    const parsed = adapterServicePeerProfileSchema.safeParse(this.ctx.props);
    if (!parsed.success || new Set(parsed.data.calls).size !== parsed.data.calls.length) {
      throw new Error("Adapter service binding props are invalid");
    }
    return parsed.data;
  }
}

export class GatewayEntrypoint
  extends WorkerEntrypoint<GatewayEnv>
  implements MailGatewayService, ManagedTelegramGatewayService
{
  async acceptInboundMail(
    installation: AdapterInstallationContext,
    metadata: ManagedInboundMailMetadata,
    body: BinaryBody,
  ): Promise<ManagedInboundMailAccepted> {
    return await this.acceptManagedInboundMail(installation, metadata, body);
  }

  async completeInboundMail(
    installation: AdapterInstallationContext,
    completion: ManagedInboundMailCompletion,
  ): Promise<void> {
    await this.completeManagedInboundMail(installation, completion);
  }

  async resolveOutboundMailReference(
    installation: AdapterInstallationContext,
    lookup: ManagedOutboundMailLookup,
  ): Promise<ManagedOutboundMailReference | null> {
    const installationId = resolveAdapterInstallationId(this.env, installation);
    const gate = await managedInstallationWorkGate(this.env, installationId);
    if (!gate.allowed) throw new Error(gate.message);
    const kernel = await getKernelByInstallationId(this.env.KERNEL, installationId);
    return await kernel.resolveOutboundMailReference(lookup);
  }

  async claimOutboundMail(
    installation: AdapterInstallationContext,
    reference: ManagedOutboundMailReference,
  ): Promise<ManagedOutboundMailClaimOutcome> {
    return await this.claimManagedOutboundMail(installation, reference);
  }

  async completeOutboundMail(
    installation: AdapterInstallationContext,
    completion: ManagedOutboundMailCompletion,
  ): Promise<void> {
    await this.completeManagedOutboundMail(installation, completion);
  }

  async acceptManagedInboundMail(
    installation: AdapterInstallationContext,
    metadata: ManagedInboundMailMetadata,
    body: BinaryBody,
  ): Promise<ManagedInboundMailAccepted> {
    try {
      const installationId = resolveAdapterInstallationId(this.env, installation);
      const gate = await managedInstallationWorkGate(this.env, installationId);
      if (!gate.allowed) throw new Error(gate.message);
      const kernel = await getKernelByInstallationId(this.env.KERNEL, installationId);
      return await kernel.acceptManagedInboundMail(metadata, body);
    } finally {
      if (!body.stream.locked) {
        await body.stream.cancel("Managed mail Gateway request completed").catch(() => {});
      }
    }
  }

  async completeManagedInboundMail(
    installation: AdapterInstallationContext,
    completion: ManagedInboundMailCompletion,
  ): Promise<void> {
    const installationId = resolveAdapterInstallationId(this.env, installation);
    const gate = await managedInstallationWorkGate(this.env, installationId);
    if (!gate.allowed) throw new Error(gate.message);
    const kernel = await getKernelByInstallationId(this.env.KERNEL, installationId);
    await kernel.completeManagedInboundMail(completion);
  }

  async claimManagedOutboundMail(
    installation: AdapterInstallationContext,
    reference: ManagedOutboundMailReference,
  ): Promise<ManagedOutboundMailClaimOutcome> {
    const installationId = resolveAdapterInstallationId(this.env, installation);
    const gate = await managedInstallationWorkGate(this.env, installationId);
    if (!gate.allowed) throw new Error(gate.message);
    const kernel = await getKernelByInstallationId(this.env.KERNEL, installationId);
    return await kernel.claimManagedOutboundMail(reference);
  }

  async completeManagedOutboundMail(
    installation: AdapterInstallationContext,
    completion: ManagedOutboundMailCompletion,
  ): Promise<void> {
    const installationId = resolveAdapterInstallationId(this.env, installation);
    const directory = this.env.INSTALLATION_DIRECTORY;
    const result = await directory.resolveInstallation(installationId);
    if (!result.found) return;
    if (result.installationId !== installationId) {
      throw new Error("Managed installation identity does not match directory state");
    }
    const kernel = await getKernelByInstallationId(this.env.KERNEL, installationId);
    await kernel.completeManagedOutboundMail(completion);
  }

  async unlinkManagedTelegramIdentity(
    input: UnlinkManagedTelegramIdentityInput,
  ): Promise<UnlinkManagedTelegramIdentityResult> {
    if (!this.env.INSTALLATION_DIRECTORY) {
      throw new Error("Managed Telegram is not enabled");
    }
    const installationId = parseInstallationId(input?.installationId);
    const directory = await this.env.INSTALLATION_DIRECTORY.resolveInstallation(installationId);
    if (!directory.found || directory.installationId !== installationId) {
      return { removed: false };
    }
    const kernel = await getKernelByInstallationId(this.env.KERNEL, installationId);
    return await kernel.unlinkManagedTelegramIdentity({ ...input, installationId });
  }
}

async function routeAdapterServiceFrame(
  bindings: GatewayEnv,
  installation: AdapterInstallationContext,
  profile: ServicePeerProfile,
  frame: Frame,
): Promise<Frame | null> {
  const body = adapterServiceFrameBody(frame);
  try {
    const installationId = resolveAdapterInstallationId(bindings, installation);
    const gate = await managedInstallationWorkGate(bindings, installationId);
    if (!gate.allowed) {
      if (body && !body.stream.locked) {
        await body.stream.cancel(gate.message).catch(() => {});
      }
      return frame.type === "req"
        ? {
            type: "res",
            id: frame.id,
            ok: false,
            error: { code: gate.code, message: gate.message },
          }
        : null;
    }
    const kernelStub: unknown = await getKernelByInstallationId(bindings.KERNEL, installationId);
    // SAFETY: this namespace is generated from Kernel; the narrow view avoids
    // recursively expanding every unrelated RPC method in Cloudflare's stub type.
    const kernel = kernelStub as {
      peerFrame(profile: ServicePeerProfile, frame: Frame): Promise<Frame | null>;
    };
    return await kernel.peerFrame(profile, frame);
  } catch (error) {
    if (body && !body.stream.locked) {
      await body.stream.cancel("Gateway service request failed").catch(() => {});
    }
    console.error("[GatewayEntrypoint] serviceFrame failed:", error);
    return null;
  }
}

async function routeAdapterLinkedPeerFrame(
  bindings: GatewayEnv,
  installation: AdapterInstallationContext,
  profile: ServicePeerProfile,
  context: AdapterLinkedPeerContext,
  frame: Frame,
): Promise<Frame | null> {
  const installationId = resolveAdapterInstallationId(bindings, installation);
  const gate = await managedInstallationWorkGate(bindings, installationId);
  if (!gate.allowed) {
    return frame.type === "req"
      ? {
          type: "res",
          id: frame.id,
          ok: false,
          error: { code: gate.code, message: gate.message },
        }
      : null;
  }
  const kernelStub: unknown = await getKernelByInstallationId(bindings.KERNEL, installationId);
  // SAFETY: this namespace is generated from Kernel; the narrow view avoids
  // recursively expanding every unrelated RPC method in Cloudflare's stub type.
  const kernel = kernelStub as {
    linkedAdapterPeerFrame(
      profile: ServicePeerProfile,
      context: AdapterLinkedPeerContext,
      frame: Frame,
    ): Promise<Frame | null>;
  };
  return await kernel.linkedAdapterPeerFrame(profile, context, frame);
}

async function failLinkedPeerFrame(
  inputFrame: Frame,
  cause: unknown,
  error: FrameError,
): Promise<Frame | null> {
  await cancelBinaryBody(adapterServiceFrameBody(inputFrame), error.message);
  console.error("[AdapterGatewayEntrypoint] linkedPeerFrame failed:", cause);
  const parsedCandidate = adapterGatewayFrameSchema.safeParse(inputFrame);
  return parsedCandidate.success && parsedCandidate.data.type === "req"
    ? { type: "res", id: parsedCandidate.data.id, ok: false, error }
    : null;
}

function requireAdapterServiceFrame(value: Frame): Frame {
  const parsed = adapterGatewayFrameSchema.safeParse(value);
  if (!parsed.success) throw new Error("Gateway serviceFrame frame is invalid");
  return value;
}

const adapterServiceFrameBodySchema = z.object({ body: binaryBodySchema });

function adapterServiceFrameBody(
  value: Frame,
): BinaryBody | undefined {
  const parsed = adapterServiceFrameBodySchema.safeParse(value);
  return parsed.success ? parsed.data.body : undefined;
}

function resolveAdapterInstallationId(
  bindings: GatewayEnv,
  installation: AdapterInstallationContext,
): string {
  if (!bindings.INSTALLATION_DIRECTORY) throw new Error("Installation directory is not configured");
  return parseInstallationId(installation?.installationId);
}
