import { env, exports } from "cloudflare:workers";
import { createExecutionContext, listDurableObjectIds, runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type JsonValue, decodeInferenceExecutionStream } from "@humansandmachines/gsv/protocol";
import type { InferenceExecutionRequest, InferenceExecutionService, InferenceExecutor } from "@humansandmachines/gsv/services/inference-execution";
import type { ManagedInferenceResult } from "@humansandmachines/gsv/services/inference";
import { RoutedInferenceTransport } from "../../gateway/src/inference/transport";
import { ExecutorStore } from "../../../packages/inference/src/executor/store";
import { executorImage, executorLimits } from "../../../packages/inference/src/executor/config";
import { InferenceService } from "./index";
import { telemetryRecordSchema } from "@humansandmachines/gsv/telemetry";
import type { InferenceServiceEnvironment } from "@humansandmachines/gsv-inference/executor";

const serviceBinding: unknown = exports.default;
// SAFETY: The configured entrypoint implements the public execution service.
const service = serviceBinding as InferenceExecutionService;
const directoryBinding: unknown = env.INSTALLATION_DIRECTORY;
// SAFETY: The test-only directory implements setState in vitest.config.ts.
const directory = directoryBinding as { setState(id: string, state: string): Promise<void> };
function request(installationId: string, logicalRequestId = crypto.randomUUID()): InferenceExecutionRequest {
  return { version: 1, installationId, logicalRequestId, actor: { localUid: 1000 }, connection: { provider: "workers-ai", model: "@cf/zai-org/glm-5.3-flash", apiKey: "", maxTokens: 32, contextWindowTokens: null }, messages: [{ role: "user", content: "test input" }], timeoutMs: 10_000, deadlineAt: Date.now() + 10_000 };
}
function completion(): Response {
  const chunk = (data: JsonValue) => `data: ${JSON.stringify(data)}\n\n`;
  return new Response(chunk({ id: "response", choices: [{ index: 0, delta: { content: "hello" } }] }) + chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }) + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
}
async function generate(executor: InferenceExecutor, input: InferenceExecutionRequest, streaming: boolean): Promise<ManagedInferenceResult> {
  if (!streaming) return executor.generate(input);
  for await (const event of decodeInferenceExecutionStream(await executor.generateStream(input))) {
    if (event.type === "done") return event.message;
    if (event.type === "error") return event.error;
  }
  throw new Error("Missing terminal inference result");
}
async function rows(id: string) {
  return runInDurableObject(env.INFERENCE_EXECUTORS.getByName(id), (_instance, state) => ({
    requests: state.storage.sql.exec("SELECT * FROM executor_requests ORDER BY accepted_at").toArray(),
    usage: state.storage.sql.exec("SELECT * FROM executor_usage").toArray(),
  }));
}
afterEach(() => vi.unstubAllGlobals());

class SelectedTransport extends RoutedInferenceTransport {
  readonly requested: string[];
  readonly aborted: string[] = [];
  private readonly state: { bodyCancelled: boolean };
  get bodyCancelled(): boolean { return this.state.bodyCancelled; }
  constructor(mode: "complete" | "stream" | "disconnect") {
    const requested: string[] = [];
    const state = { bodyCancelled: false };
    super(async (input, init) => {
      const request = new Request(input, init);
      requested.push(request.url);
      if (mode === "disconnect") throw new Error("Selected target disconnected");
      if (mode === "complete") return completion();
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n'));
        },
        cancel: () => { state.bodyCancelled = true; },
      }), { headers: { "content-type": "text/event-stream" } });
    });
    this.requested = requested;
    this.state = state;
  }
  async abort(id: string): Promise<void> { this.aborted.push(id); await super.abort(id); }
}

function transportedRequest(id: string): InferenceExecutionRequest {
  const input = request(id);
  input.connection = { ...input.connection, provider: "custom", model: "test-model", baseUrl: "https://selected-target.invalid/v1", providerStyle: "openai-chat-completions", apiKey: "transient-test-credential" };
  return input;
}

describe("public inference executor RPC", () => {
  it.each([false, true])("recovers native connection failures before output, streaming=%s", async (streaming) => {
    const bindingFetch = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("Network connection lost."))
      .mockRejectedValueOnce(new Error("Network connection lost."))
      .mockImplementationOnce(async () => completion());
    vi.stubGlobal("fetch", bindingFetch);
    const id = `space_connection_retry_${streaming}`;
    const executor = await service.getExecutor(id);
    const result = await generate(executor, request(id), streaming);
    expect(result).toMatchObject({ stopReason: "stop", content: [{ type: "text", text: "hello" }] });
    expect(result.errorMessage).toBeUndefined();
    expect(bindingFetch).toHaveBeenCalledTimes(3);
    const metadata = bindingFetch.mock.calls.map(([, init]) => JSON.parse(new Headers(init?.headers).get("cf-aig-metadata")!));
    expect(new Set(metadata.map((value) => value["gsv.request_id"])).size).toBe(1);
    expect(new Set(metadata.map((value) => value["gsv.attempt_id"])).size).toBe(3);
    const settled = await rows(id);
    expect(settled.requests).toHaveLength(1);
    expect(settled.requests[0]).toMatchObject({ state: "completed", reserved_tokens: 0, output_tokens: 1 });
  });

  it.each([false, true])("bounds failed acquisition and retains its private cause, streaming=%s", async (streaming) => {
    const bindingFetch = vi.fn<typeof fetch>(async () => { throw new Error("Fixture transport unavailable"); });
    vi.stubGlobal("fetch", bindingFetch);
    const id = `space_connection_failure_${streaming}`;
    const executor = await service.getExecutor(id);
    expect(await generate(executor, request(id), streaming)).toMatchObject({
      stopReason: "error", errorMessage: "Connection error.: Fixture transport unavailable",
    });
    expect(bindingFetch).toHaveBeenCalledTimes(3);
    expect((await rows(id)).requests).toMatchObject([{ state: "error", reserved_tokens: 0 }]);
  });

  it("does not retry a permanent provider rejection", async () => {
    const bindingFetch = vi.fn<typeof fetch>(async () => Response.json({ error: { message: "Fixture unauthorized" } }, { status: 401 }));
    vi.stubGlobal("fetch", bindingFetch);
    const id = "space_connection_unauthorized";
    const executor = await service.getExecutor(id);
    expect(await executor.generate(request(id))).toMatchObject({ stopReason: "error", errorMessage: expect.stringContaining("Fixture unauthorized") });
    expect(bindingFetch).toHaveBeenCalledOnce();
  });

  it.each([false, true])("cancels native retry backoff without another dispatch, streaming=%s", async (streaming) => {
    const dispatched = Promise.withResolvers<void>();
    const bindingFetch = vi.fn<typeof fetch>(async () => {
      dispatched.resolve();
      throw new Error("Network connection lost.");
    });
    vi.stubGlobal("fetch", bindingFetch);
    const id = `space_connection_cancel_${streaming}`;
    const input = request(id);
    const executor = await service.getExecutor(id);
    const pending = generate(executor, input, streaming);
    await dispatched.promise;
    await env.INFERENCE_EXECUTORS.getByName(id).abort(input.logicalRequestId);
    expect(await pending).toMatchObject({ stopReason: "aborted" });
    expect(bindingFetch).toHaveBeenCalledOnce();
    expect((await rows(id)).requests).toMatchObject([{ state: "cancelled", reserved_tokens: 0 }]);
  });

  it("does not restart a native request after response output begins", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const bindingFetch = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
        value.enqueue(new TextEncoder().encode('data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n'));
      },
    }), { headers: { "content-type": "text/event-stream" } }));
    vi.stubGlobal("fetch", bindingFetch);
    const id = "space_connection_stream_failure";
    const executor = await service.getExecutor(id);
    const events = [];
    for await (const event of decodeInferenceExecutionStream(await executor.generateStream(request(id)))) {
      events.push(event);
      if (event.type === "text_delta") {
        await runInDurableObject(env.INFERENCE_EXECUTORS.getByName(id), () => {
          controller.error(new Error("Network connection lost."));
        });
      }
    }
    expect(events.some((event) => event.type === "text_delta" && event.delta === "partial")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "error", error: { errorMessage: "Network connection lost." } });
    expect(bindingFetch).toHaveBeenCalledOnce();
  });

  it("reports metadata outcomes with optional lookup correlation", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const bindings: unknown = env;
    // SAFETY: vitest.config.ts supplies the typed directory RPC behind the generated Fetcher binding.
    const configured = bindings as InferenceServiceEnvironment;
    const local = new InferenceService(createExecutionContext(), { ...configured, GSV_TELEMETRY_ENABLED: true });
    const lookup = { installationId: "inst_metadata", lookupId: crypto.randomUUID() };
    try {
      await expect(local.resolveModel("gsv", "default", lookup)).resolves.toMatchObject({ contextWindowTokens: 1_048_576 });
      expect(telemetryRecordSchema.parse(log.mock.calls[0][0])).toMatchObject({
        component: "inference", installationId: lookup.installationId,
        event: { name: "inference.metadata.finished", properties: { lookupId: lookup.lookupId, outcome: "ok" } },
      });
      await expect(local.resolveModel("x".repeat(201), "private-model", lookup)).rejects.toThrow("Invalid inference model");
      expect(log.mock.calls[1][0].event.properties.outcome).toBe("error");
      expect(JSON.stringify(log.mock.calls)).not.toContain("private-model");
      await local.resolveModel("gsv", "default", { ...lookup, lookupId: "invalid" });
      expect(log).toHaveBeenCalledTimes(2);
      await expect(service.resolveModel("gsv", "default", lookup)).resolves.toMatchObject({ contextWindowTokens: 1_048_576 });
    } finally { log.mockRestore(); }
  });
  it.each(["default", "InferenceService"] as const)("serves execution through the %s entrypoint", async (entrypoint) => {
    const binding: unknown = exports[entrypoint];
    // SAFETY: Both real Worker entrypoints implement the public execution contract.
    const configured = binding as InferenceExecutionService;
    expect(await configured.resolveModel("gsv", "default")).toMatchObject({ provider: "gsv", model: "default" });
    const executor = await configured.getExecutor(`space_entrypoint_${entrypoint}`);
    await expect(Promise.resolve(executor.media({
      version: 1, installationId: "another_space", logicalRequestId: crypto.randomUUID(),
      actor: { localUid: 1000 }, timeoutMs: 10_000, deadlineAt: Date.now() + 10_000,
      kind: "transcription", input: { provider: "workers-ai", model: "@cf/openai/whisper-large-v3-turbo", maxInputBytes: 4 },
    }))).rejects.toThrow("scope mismatch");
  });

  it("resolves operator defaults and newly available binding models", async () => {
    expect(await service.resolveModel("gsv", "default")).toMatchObject({ provider: "gsv", model: "default", contextWindowTokens: 1_048_576 });
    expect(await service.resolveModel("workers-ai", "@cf/test/new-model")).toMatchObject({ contextWindowTokens: 12345 });
  });
  it("rejects unknown installations before allocating durable state", async () => {
    const before = await listDurableObjectIds(env.INFERENCE_EXECUTORS);
    await expect(Promise.resolve(service.getExecutor("space_missing"))).rejects.toThrow("not active");
    expect(await listDurableObjectIds(env.INFERENCE_EXECUTORS)).toHaveLength(before.length);
  });

  it("keeps identities and monthly usage isolated between two installations", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion()));
    const a = await service.getExecutor("space_a");
    const b = await service.getExecutor("space_b");
    const input = request("space_a", "same-request");
    await expect(Promise.resolve(a.generate({ ...input, installationId: "space_b" }))).rejects.toThrow("scope mismatch");
    expect((await a.generate(input)).stopReason).toBe("stop");
    expect((await b.generate({ ...input, installationId: "space_b" })).stopReason).toBe("stop");
    expect((await rows("space_a")).usage[0]).toMatchObject({ requests: 1, output_tokens: 1, reserved_tokens: 0 });
    expect((await rows("space_b")).usage[0]).toMatchObject({ requests: 1, output_tokens: 1, reserved_tokens: 0 });
    await expect(Promise.resolve(a.generate(input))).rejects.toThrow("already been used");
    const serialized = JSON.stringify(await rows("space_a"));
    expect(serialized).not.toContain("test input");
    expect(serialized).not.toContain("hello");
  });

  it("attributes concurrent native dispatches to their owning spaces despite forged request metadata", async () => {
    const dispatched: { metadata: Record<string, string>; collectLog: string | null }[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const bindingFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      dispatched.push({
        // SAFETY: The assertions below validate the complete emitted metadata shape.
        metadata: JSON.parse(headers.get("cf-aig-metadata") ?? "{}") as Record<string, string>,
        collectLog: headers.get("cf-aig-collect-log"),
      });
      if (dispatched.length === 2) release();
      await held;
      return completion();
    });
    vi.stubGlobal("fetch", bindingFetch);
    const ids = ["space_metadata_a", "space_metadata_b"];
    const executors = await Promise.all(ids.map((id) => service.getExecutor(id)));
    const inputs = ids.map((id) => ({
      ...request(id, "same-logical-request"),
      attribution: { installationId: "forged-space", logicalRequestId: "forged-request", attemptId: "forged-attempt" },
      metadata: { "gsv.installation_id": "forged-space", "gsv.request_id": "forged-request", "gsv.attempt_id": "forged-attempt" },
    }));
    await expect(Promise.resolve(executors[0]!.generate(inputs[1]!))).rejects.toThrow("scope mismatch");
    expect(bindingFetch).not.toHaveBeenCalled();

    const results = await Promise.all(executors.map((executor, index) => executor.generate(inputs[index]!)));
    expect(results.map((result) => result.stopReason)).toEqual(["stop", "stop"]);
    expect(bindingFetch).toHaveBeenCalledTimes(2);
    expect(dispatched.map((entry) => entry.metadata["gsv.installation_id"]).sort()).toEqual(ids);
    for (const entry of dispatched) {
      expect(entry.metadata).toMatchObject({
        "gsv.installation_id": expect.stringMatching(/^space_metadata_[ab]$/),
        "gsv.request_id": "same-logical-request",
        "gsv.attempt_id": expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
      });
      expect(entry.collectLog).toBe("false");
    }
    expect(new Set(dispatched.map((entry) => entry.metadata["gsv.attempt_id"])).size).toBe(2);
  });

  it("streams generic provider identity through the real RPC codec", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion()));
    const executor = await service.getExecutor("space_stream");
    const stream = await executor.generateStream(request("space_stream"));
    const events = [];
    for await (const event of decodeInferenceExecutionStream(stream)) events.push(event);
    expect(events.some((event) => event.type === "text_delta" && event.delta === "hello")).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "done", message: { provider: "workers-ai", stopReason: "stop" } });
  });

  it("preserves completed requests when the client releases each stream and target at its terminal event", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion()));
    const id = "space_stream_release";
    for (let index = 0; index < 2; index++) {
      // SAFETY: The real RPC result owns the platform's target disposer.
      using executor = await service.getExecutor(id) as InferenceExecutor & Disposable;
      const stream = await executor.generateStream(request(id));
      let completed = false;
      for await (const event of decodeInferenceExecutionStream(stream)) {
        if (event.type === "error") throw new Error(event.error.errorMessage);
        if (event.type === "done") {
          completed = true;
          break;
        }
      }
      expect(completed).toBe(true);
    }
    const settled = await rows(id);
    expect(settled.requests).toHaveLength(2);
    expect(settled.requests.map((row) => row.state)).toEqual(["completed", "completed"]);
    expect(settled.usage[0]).toMatchObject({ requests: 2, output_tokens: 2, reserved_tokens: 0 });
  });

  it("rechecks restriction at admission while allowing cancellation", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion()));
    const executor = await service.getExecutor("space_restricted");
    await directory.setState("space_restricted", "restricted");
    await expect(Promise.resolve(executor.generate(request("space_restricted")))).rejects.toThrow("not active");
    await executor.abort("cancel-before-arrival");
    expect((await executor.generate(request("space_restricted", "cancel-before-arrival"))).stopReason).toBe("aborted");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retains the first cancellation reason when abort overtakes admission", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion()));
    const executor = await service.getExecutor("space_abort");
    await executor.abort("early", "cancelled");
    await executor.abort("early", "timeout");
    const input = request("space_abort", "early");
    input.deadlineAt = Date.now() - 1;
    expect((await executor.generate(input)).stopReason).toBe("aborted");
    await executor.abort("expired", "timeout");
    expect(await executor.generate(request("space_abort", "expired"))).toMatchObject({ stopReason: "error", errorMessage: "Inference deadline exceeded" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("bounds a stuck directory lookup by the supplied deadline", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion()));
    const executor = await service.getExecutor("space_stuck_admission");
    await directory.setState("space_stuck_admission", "stuck");
    const input = request("space_stuck_admission");
    input.deadlineAt = Date.now() + 40;
    expect(await executor.generate(input)).toMatchObject({ stopReason: "error", errorMessage: "Inference deadline exceeded" });
    expect(fetch).not.toHaveBeenCalled();
    expect((await rows(input.installationId)).usage).toHaveLength(0);
  });

  it("expires a provider that never responds and fences a late completion", async () => {
    const dispatched = Promise.withResolvers<void>();
    const provider = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const data = new TextEncoder().encode(await completion().text());
    vi.stubGlobal("fetch", vi.fn(async () => {
      dispatched.resolve();
      await provider.promise;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(data); },
        cancel() { cancelled.resolve(); },
      }), { headers: { "content-type": "text/event-stream" } });
    }));
    const executor = await service.getExecutor("space_timeout");
    const input = request("space_timeout");
    const pending = Promise.resolve(executor.generate(input));
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      await dispatched.promise;
      clock = vi.spyOn(Date, "now").mockReturnValue(input.deadlineAt + 1);
      await runDurableObjectAlarm(env.INFERENCE_EXECUTORS.getByName(input.installationId));
      expect(await pending).toMatchObject({ stopReason: "error", errorMessage: "Inference deadline exceeded" });
      provider.resolve();
      await cancelled.promise;
      expect((await rows(input.installationId)).requests[0]).toMatchObject({ state: "timeout", output_tokens: 32, reserved_tokens: 0 });
    } finally {
      clock?.mockRestore();
      provider.resolve();
      await env.INFERENCE_EXECUTORS.getByName(input.installationId).abort(input.logicalRequestId);
      await pending;
    }
  });

  it("cancels native response bodies that arrive after the deadline", async () => {
    let entered!: () => void;
    const dispatched = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let cancelled!: () => void;
    const cancellation = new Promise<void>((resolve) => { cancelled = resolve; });
    const cancel = vi.fn(() => { cancelled(); });
    vi.stubGlobal("fetch", vi.fn(async () => {
      entered();
      await held;
      return new Response(new ReadableStream({ cancel }), { headers: { "content-type": "text/event-stream" } });
    }));
    const executor = await service.getExecutor("space_late_body");
    const input = request("space_late_body");
    const pending = Promise.resolve(executor.generate(input));
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      await dispatched;
      expect(fetch).toHaveBeenCalledTimes(1);
      // Expire admitted work through the real persisted deadline, independently of RPC startup time.
      clock = vi.spyOn(Date, "now").mockReturnValue(input.deadlineAt + 1);
      await runDurableObjectAlarm(env.INFERENCE_EXECUTORS.getByName(input.installationId));
      expect(await pending).toMatchObject({ stopReason: "error", errorMessage: "Inference deadline exceeded" });
      expect(cancel).not.toHaveBeenCalled();
      release();
      await cancellation;
      expect(cancel).toHaveBeenCalledTimes(1);
      expect((await rows(input.installationId)).requests[0]).toMatchObject({ state: "timeout", reserved_tokens: 0 });
    } finally {
      clock?.mockRestore();
      release();
      await env.INFERENCE_EXECUTORS.getByName(input.installationId).abort(input.logicalRequestId);
      await pending;
    }
  });

  it("reserves capacity across concurrent requests and enforces request limits", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completion()));
    const executor = await service.getExecutor("space_limits");
    for (let index = 0; index < 3; index++) expect((await executor.generate(request("space_limits"))).stopReason).toBe("stop");
    await expect(Promise.resolve(executor.generate(request("space_limits")))).rejects.toThrow("request limit");
    expect((await rows("space_limits")).usage[0]).toMatchObject({ requests: 3, reserved_tokens: 0 });
  });

  it("holds token reservations across concurrent requests", async () => {
    const dispatched = Promise.withResolvers<void>();
    vi.stubGlobal("fetch", vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) throw new Error("Expected a cancellable provider request");
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      dispatched.resolve();
    })));
    const executor = await service.getExecutor("space_concurrent");
    const first = request("space_concurrent");
    first.connection.maxTokens = 64;
    const pending = Promise.resolve(executor.generate(first));
    try {
      await dispatched.promise;
      const activeExecutor = await service.getExecutor(first.installationId);
      const second = request("space_concurrent");
      second.connection.maxTokens = 64;
      await expect(Promise.resolve(activeExecutor.generate(second))).rejects.toThrow("output token limit");
      await activeExecutor.abort(first.logicalRequestId);
      expect((await pending).stopReason).toBe("aborted");
      expect((await rows(first.installationId)).usage[0]).toMatchObject({ requests: 1, output_tokens: 64, reserved_tokens: 0 });
    } finally {
      await env.INFERENCE_EXECUTORS.getByName(first.installationId).abort(first.logicalRequestId);
      await pending;
    }
  });

  it("supports explicit unlimited monthly quotas while requiring positive request bounds", async () => {
    const id = "space_unlimited";
    await service.getExecutor(id);
    await runInDurableObject(env.INFERENCE_EXECUTORS.getByName(id), (_instance, state) => {
      const store = new ExecutorStore(state.storage);
      const limits = { monthlyRequests: 0, monthlyOutputTokens: 0, monthlyImageTokens: 0, maxOutputTokens: 64, maxDurationMs: 1000 };
      for (let count = 0; count < 5; count++) store.admit(`unlimited-${count}`, 1000, Date.now() + 1000, 64, limits);
      expect(state.storage.sql.exec("SELECT * FROM executor_usage").one()).toMatchObject({ requests: 5, reserved_tokens: 320 });
      store.recover();
    });
    const base = { INSTALLATION_DIRECTORY: { resolveInstallation: async () => ({ found: false as const }), resolveHostname: async () => ({ found: false as const }) } };
    expect(executorLimits({ ...base, INFERENCE_MONTHLY_REQUESTS: 0, INFERENCE_MONTHLY_OUTPUT_TOKENS: 0 })).toMatchObject({ monthlyRequests: 0, monthlyOutputTokens: 0 });
    expect(() => executorLimits({ ...base, INFERENCE_MAX_OUTPUT_TOKENS: 0 })).toThrow("operator limit");
    expect(() => executorLimits({ ...base, INFERENCE_MAX_DURATION_MS: 0 })).toThrow("operator limit");
  });

  it("resolves the operator's image model and refuses other third-party models", () => {
    const base = { INSTALLATION_DIRECTORY: { resolveInstallation: async () => ({ found: false as const }), resolveHostname: async () => ({ found: false as const }) } };
    const operator = { ...base, INFERENCE_DEFAULT_IMAGE_MODEL: "google/nano-banana-2.1" };
    const image = { provider: "workers-ai", model: "default", prompt: "a poster" };
    expect(executorImage(base, image)).toMatchObject({ input: { model: "@cf/black-forest-labs/flux-1-schnell" }, tokens: 0 });
    expect(executorImage(operator, image)).toMatchObject({ input: { model: "google/nano-banana-2.1" }, tokens: 1_120 });
    expect(executorImage(operator, { ...image, size: "2K" }).tokens).toBe(1_680);
    expect(executorImage(operator, { ...image, size: "4k" }).tokens).toBe(3_780);
    expect(executorImage(operator, { ...image, model: "@cf/leonardo/phoenix-1.0" })).toMatchObject({ input: { model: "@cf/leonardo/phoenix-1.0" }, tokens: 0 });
    expect(executorImage(operator, { ...image, provider: "openai", model: "gpt-image-1.5" })).toMatchObject({ input: { model: "gpt-image-1.5" }, tokens: 0 });
    expect(() => executorImage(operator, { ...image, model: "openai/gpt-image-2.6-sunburst" })).toThrow("is not available");
    expect(() => executorImage(base, { ...image, model: "google/nano-banana-2.1" })).toThrow("is not available");
  });

  it("caps images by output tokens and returns the allowance when the provider fails", async () => {
    const id = "space_images";
    await service.getExecutor(id);
    await runInDurableObject(env.INFERENCE_EXECUTORS.getByName(id), (_instance, state) => {
      const store = new ExecutorStore(state.storage);
      const limits = { monthlyRequests: 0, monthlyOutputTokens: 0, monthlyImageTokens: 5_000, maxOutputTokens: 64, maxDurationMs: 1000 };
      const admit = (request: string, tokens: number) => store.admit(request, 1000, Date.now() + 1000, 0, limits, tokens);
      const used = () => state.storage.sql.exec("SELECT image_tokens, output_tokens, reserved_tokens FROM executor_usage").one();
      admit("four-k", 3_780);
      expect(() => admit("too-many", 1_680)).toThrow("Monthly image allowance is used up");
      admit("one-k", 1_120);
      expect(used()).toMatchObject({ image_tokens: 4_900, output_tokens: 0, reserved_tokens: 0 });
      store.finish("one-k", "error");
      expect(used()).toMatchObject({ image_tokens: 3_780 });
      store.finish("four-k", "cancelled");
      expect(used()).toMatchObject({ image_tokens: 3_780 });
      admit("text", 0);
      store.finish("text", "completed", 0);
      expect(used()).toMatchObject({ image_tokens: 3_780 });
      const unlimited = { ...limits, monthlyImageTokens: 0 };
      store.admit("unlimited", 1000, Date.now() + 1000, 0, unlimited, 1_000_000);
      store.recover();
    });
  });

  it("uses the selected transport across RPC without persisting credentials", async () => {
    const executor = await service.getExecutor("space_transport");
    const transport = new SelectedTransport("complete");
    const stream = await executor.generateStream(transportedRequest("space_transport"), transport);
    const events = [];
    for await (const event of decodeInferenceExecutionStream(stream)) events.push(event);
    const last = events.at(-1);
    if (last?.type === "error") throw new Error(last.error.errorMessage);
    expect(last).toMatchObject({ type: "done" });
    expect(transport.requested).toEqual(["https://selected-target.invalid/v1/chat/completions"]);
    expect(JSON.stringify(await rows("space_transport"))).not.toContain("transient-test-credential");
  });

  it("propagates explicit cancellation through RPC to an open provider body", async () => {
    const executor = await service.getExecutor("space_transport_abort");
    const transport = new SelectedTransport("stream");
    const input = transportedRequest("space_transport_abort");
    const stream = await executor.generateStream(input, transport);
    const iterator = decodeInferenceExecutionStream(stream);
    for (let count = 0; count < 20; count++) {
      const event = await iterator.next();
      expect(event.done).toBe(false);
      expect(event.value?.type).not.toBe("error");
      if (event.value?.type === "text_delta") break;
    }
    await executor.abort(input.logicalRequestId);
    const terminal = await iterator.next();
    expect(terminal.value).toMatchObject({ type: "error", reason: "aborted" });
    await iterator.return(undefined);
    await vi.waitFor(() => expect(transport.aborted).toHaveLength(1));
    await vi.waitFor(() => expect(transport.bodyCancelled).toBe(true));
  });

  it("settles a disconnected selected transport without a fallback request", async () => {
    const executor = await service.getExecutor("space_disconnect");
    const transport = new SelectedTransport("disconnect");
    const stream = await executor.generateStream(transportedRequest("space_disconnect"), transport);
    const events = [];
    for await (const event of decodeInferenceExecutionStream(stream)) events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "error", reason: "error" });
    expect(transport.requested).toHaveLength(1);
    expect((await rows("space_disconnect")).requests[0]).toMatchObject({ state: "error", reserved_tokens: 0 });
  });

  it("executes media with a separate body and cancels an oversized body", async () => {
    const executor = await service.getExecutor("space_media");
    const identity = request("space_media");
    const input = { ...identity, kind: "transcription" as const, input: { provider: "workers-ai", model: "@cf/openai/whisper-large-v3-turbo", maxInputBytes: 4 } };
    const result = await executor.media(input, new Response(new Uint8Array([1, 2])).body!);
    expect(result).toMatchObject({ kind: "transcription", result: { text: "transcribed" } });
    await expect(Promise.resolve(executor.media({ ...input, logicalRequestId: "oversized" }, new Response(new Uint8Array(5)).body!))).rejects.toThrow("too large");
  });

  it("recovers interrupted reservations and expires request metadata by alarm", async () => {
    const id = "space_restart";
    await service.getExecutor(id);
    await runInDurableObject(env.INFERENCE_EXECUTORS.getByName(id), async (_instance, state) => {
      const store = new ExecutorStore(state.storage);
      store.admit("lost", 1000, Date.now() + 1000, 25, { monthlyRequests: 3, monthlyOutputTokens: 100, monthlyImageTokens: 0, maxOutputTokens: 64, maxDurationMs: 1000 });
      store.recover();
      expect(store.get("lost")).toMatchObject({ state: "interrupted", output_tokens: 25 });
      state.storage.sql.exec("UPDATE executor_requests SET expires_at = ?", Date.now() - 1);
      await state.storage.setAlarm(Date.now());
    });
    await runDurableObjectAlarm(env.INFERENCE_EXECUTORS.getByName(id));
    expect((await rows(id)).requests).toHaveLength(0);
  });
});
