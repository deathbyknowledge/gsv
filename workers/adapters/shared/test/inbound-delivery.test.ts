import { describe, expect, it, vi } from "vitest";

import {
  adapterInboundResultDisposition,
  adapterInboundRequiresPairing,
  InboundDeliveryLedger,
  isTerminalAdapterInboundResult,
} from "../src/inbound-delivery";

class MemoryTransaction {
  constructor(
    private readonly values: Map<string, unknown>,
    private readonly alarm: { value: number | null },
  ) {}

  async get<T>(key: string): Promise<T | undefined> {
// SAFETY: This test fixture deliberately supplies the contract shape under test.
    // SAFETY: The fixture returns the value previously stored under this key.
    return this.values.get(key) as T | undefined;
// SAFETY: This test fixture deliberately supplies the contract shape under test.
  }

  async put<T>(key: string, value: T): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string | string[]): Promise<boolean | number> {
    if (Array.isArray(key)) {
      return key.reduce(
        (count, item) => count + (this.values.delete(item) ? 1 : 0),
        0,
      );
    }
    return this.values.delete(key);
  }

  async getAlarm(): Promise<number | null> {
    return this.alarm.value;
  }

  async setAlarm(value: number): Promise<void> {
    this.alarm.value = value;
  }

  async deleteAlarm(): Promise<void> { this.alarm.value = null; }

  async list<T>(options?: {
    prefix?: string;
    limit?: number;
// SAFETY: This test fixture deliberately supplies the contract shape under test.
  }): Promise<Map<string, T>> {
    const entries = [...this.values.entries()]
// SAFETY: This test fixture deliberately supplies the contract shape under test.
      .filter(([key]) => !options?.prefix || key.startsWith(options.prefix))
// SAFETY: This test fixture deliberately supplies the contract shape under test.
      .slice(0, options?.limit);
// SAFETY: This test fixture deliberately supplies the contract shape under test.
    // SAFETY: The fixture list is requested through the generic storage API.
    return new Map(entries) as Map<string, T>;
  }
}

// SAFETY: This test fixture deliberately supplies the contract shape under test.
type AlarmFixture = { value: number | null };

class MemoryStorage {
// SAFETY: This test fixture deliberately supplies the contract shape under test.
  readonly values = new Map<string, unknown>();
  readonly alarm: AlarmFixture = { value: null };
  failNextDelete = false;

  async transaction<T>(
    closure: (txn: MemoryTransaction) => Promise<T>,
  ): Promise<T> {
    return await closure(new MemoryTransaction(this.values, this.alarm));
  }

  async get<T>(key: string): Promise<T | undefined> {
    // SAFETY: The fixture returns the value previously stored under this key.
    return this.values.get(key) as T | undefined;
  }

  async put<T>(key: string, value: T): Promise<void> {
    this.values.set(key, value);
  }

  async delete(key: string): Promise<boolean> {
    if (this.failNextDelete) {
      this.failNextDelete = false;
      throw new Error("simulated crash before local acknowledgement");
    }
    return this.values.delete(key);
  }

  async getAlarm(): Promise<number | null> {
    return this.alarm.value;
  }

  async setAlarm(value: number): Promise<void> {
    this.alarm.value = value;
  }

  async list<T>(options?: {
    prefix?: string;
    limit?: number;
  }): Promise<Map<string, T>> {
    const entries = [...this.values.entries()]
      .filter(([key]) => !options?.prefix || key.startsWith(options.prefix))
      .slice(0, options?.limit);
    // SAFETY: The fixture list is requested through the generic storage API.
    return new Map(entries) as Map<string, T>;
  }
}

function ledger(
// SAFETY: This test fixture deliberately supplies the contract shape under test.
  storage: MemoryStorage,
): InboundDeliveryLedger<{ providerMessageId: string }> {
  return new InboundDeliveryLedger(
    // SAFETY: MemoryStorage implements the DurableObjectStorage methods used here.
    storage as DurableObjectStorage,
    "pending_inbound:",
  );
}

function retainedLedger(
  storage: MemoryStorage,
// SAFETY: This test fixture deliberately supplies the contract shape under test.
): InboundDeliveryLedger<
// SAFETY: This test fixture deliberately supplies the contract shape under test.
  { providerMessageId: string },
  { installationId: string; generation: string }
> {
  return new InboundDeliveryLedger(
    // SAFETY: MemoryStorage implements the DurableObjectStorage methods used here.
    storage as DurableObjectStorage,
    "retained_inbound:",
    {
      completedRetentionMs: 1_000,
      maxRecords: 4,
      pendingOrder: "key",
    },
  );
}

describe("InboundDeliveryLedger", () => {
  it("keeps duplicate ingress bound to its original space and preserves another space's alarm", async () => {
    const storage = new MemoryStorage();
    const pending = retainedLedger(storage);
    const first = { installationId: "retired-space", generation: "first-generation" };
    const second = { installationId: "other-space", generation: "second-generation" };
    await pending.enqueueAndArm("provider-duplicate", { providerMessageId: "original" }, Date.now() + 60_000, first);
    await pending.enqueueAndArm("provider-duplicate", { providerMessageId: "repeated-after-relink" }, Date.now() + 30_000, second);
    expect(await pending.inspectOwnership(first.installationId)).toMatchObject({ ownedCount: 1 });
    expect(await pending.inspectOwnership(second.installationId)).toMatchObject({ ownedCount: 0 });
    await pending.enqueueAndArm("provider-new", { providerMessageId: "new" }, Date.now() + 60_000, second);
    expect(await pending.eraseInstallation(first.installationId)).toBe(0);
    expect(await pending.pendingIds()).toEqual(["provider-new"]);
    expect(storage.alarm.value).not.toBeNull();
    expect(await pending.eraseInstallation(second.installationId)).toBe(0);
    expect(storage.alarm.value).toBeNull();
  });

  it("commits a provider payload with its earliest wake-up", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);

    await pending.enqueueAndArm(
      "provider-alarm",
      { providerMessageId: "original" },
      200,
    );
    await pending.enqueueAndArm(
      "provider-alarm",
      { providerMessageId: "replacement" },
      300,
    );
    await pending.arm(100);

    expect(storage.alarm.value).toBe(100);
    const deliver = vi.fn(async () => ({ terminal: true }));
    await pending.attempt("provider-alarm", deliver);
    expect(deliver).toHaveBeenCalledWith({ providerMessageId: "original" });
  });

  it("repairs alarms in every scheduling path without postponing earlier work", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);

    try {
      await pending.arm(1_200);
      expect(storage.alarm.value).toBe(1_200);

      storage.alarm.value = 900;
      await pending.arm(1_300);
      expect(storage.alarm.value).toBe(1_300);

      storage.alarm.value = 1_400;
      await pending.arm(1_250);
      expect(storage.alarm.value).toBe(1_250);

      storage.alarm.value = 1_100;
      await pending.arm(1_200);
      expect(storage.alarm.value).toBe(1_100);

      const enqueueStorage = new MemoryStorage();
      enqueueStorage.alarm.value = 900;
      await ledger(enqueueStorage).enqueueAndArm(
        "provider-enqueue-overdue",
        { providerMessageId: "provider-enqueue-overdue" },
        1_200,
      );
      expect(enqueueStorage.alarm.value).toBe(1_200);

      const pendingStorage = new MemoryStorage();
      pendingStorage.values.set("pending_inbound:provider-pending-overdue", {
        state: "provider",
        payload: { providerMessageId: "provider-pending-overdue" },
        createdAt: 900,
      });
      pendingStorage.alarm.value = 900;
      await expect(ledger(pendingStorage).armIfPending(1_400)).resolves.toBe(true);
      expect(pendingStorage.alarm.value).toBe(1_400);
    } finally {
      clock.mockRestore();
    }
  });

  it("replays a durable provider payload after the Gateway transport fails", async () => {
    const storage = new MemoryStorage();
    const first = ledger(storage);
    await first.enqueueAndArm("provider-1", { providerMessageId: "provider-1" }, 100);

    await expect(first.attempt("provider-1", async () => {
      throw new Error("Kernel restarted before preparing the receipt");
    })).resolves.toEqual({
      state: "pending",
      error: "Kernel restarted before preparing the receipt",
    });

    const restarted = ledger(storage);
    const deliver = vi.fn(async () => ({ terminal: true }));
    await expect(restarted.pendingIds()).resolves.toEqual(["provider-1"]);
    await expect(restarted.attempt("provider-1", deliver)).resolves.toEqual({
      state: "completed",
    });
    expect(deliver).toHaveBeenCalledWith({ providerMessageId: "provider-1" });
    await expect(restarted.pendingIds()).resolves.toEqual([]);
  });

  it("keeps an in-progress Kernel replay pending", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    await pending.enqueueAndArm("provider-2", { providerMessageId: "provider-2" }, 100);

    const result = { ok: true as const, replayed: "in_progress" as const };
    await expect(pending.attempt("provider-2", async () => ({
      terminal: isTerminalAdapterInboundResult(result),
      error: "Kernel receipt is still in progress",
    }))).resolves.toEqual({
      state: "pending",
      error: "Kernel receipt is still in progress",
    });
    await expect(pending.pendingIds()).resolves.toEqual(["provider-2"]);
    expect(isTerminalAdapterInboundResult({
      ok: false,
      error: "durably rejected",
    })).toBe(true);
    expect(isTerminalAdapterInboundResult({
      ok: true,
      replayed: "completed",
    })).toBe(true);
    expect(isTerminalAdapterInboundResult({ ok: true })).toBe(true);
  });

  it("replays when the Kernel completed but the adapter crashed before deleting", async () => {
    const storage = new MemoryStorage();
    const first = ledger(storage);
    await first.enqueueAndArm("provider-3", { providerMessageId: "provider-3" }, 100);
    storage.failNextDelete = true;

    await expect(first.attempt("provider-3", async () => ({ terminal: true })))
      .rejects.toThrow("simulated crash");

    const restarted = ledger(storage);
    const replay = vi.fn(async () => ({ terminal: true }));
    await expect(restarted.attempt("provider-3", replay)).resolves.toEqual({
      state: "completed",
    });
    expect(replay).toHaveBeenCalledTimes(1);
    await expect(restarted.pendingIds()).resolves.toEqual([]);
  });

  it("does not overwrite a provider payload when the provider replays it", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    await pending.enqueueAndArm("provider-4", { providerMessageId: "original" }, 100);
    await pending.enqueueAndArm("provider-4", { providerMessageId: "replacement" }, 100);

    const deliver = vi.fn(async () => ({ terminal: true }));
    await pending.attempt("provider-4", deliver);
    expect(deliver).toHaveBeenCalledWith({ providerMessageId: "original" });
  });

  it("re-arms durable ingress before retry work starts", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    await pending.enqueueAndArm("provider-5", { providerMessageId: "provider-5" }, 200);

    storage.alarm.value = null;
    await expect(pending.armIfPending(100)).resolves.toBe(true);
    expect(storage.alarm.value).toBe(100);

    await pending.attempt("provider-5", async () => ({ terminal: true }));
    storage.alarm.value = null;
    await expect(pending.armIfPending(300)).resolves.toBe(false);
    expect(storage.alarm.value).toBeNull();
  });

  it("drains a delivery that arrives during a pass without waiting for a retry", async () => {
    const pending = ledger(new MemoryStorage());
    await pending.enqueueAndArm("first", { providerMessageId: "first" }, 100);
    const attempted: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const attempt = async (deliveryId: string) => await pending.attempt(deliveryId, async () => {
      attempted.push(deliveryId);
      if (deliveryId === "first") await held;
      return { terminal: true };
    });

    const running = pending.drain(attempt);
    await vi.waitFor(() => { expect(attempted).toEqual(["first"]); });
    await pending.enqueueAndArm("second", { providerMessageId: "second" }, 100);
    const joined = pending.drain(attempt);
    release();
    await Promise.all([running, joined]);

    expect(attempted).toEqual(["first", "second"]);
    await expect(pending.pendingIds()).resolves.toEqual([]);
  });

  it("ends a drain at a delivery that stays pending and keeps later ones in order", async () => {
    const pending = ledger(new MemoryStorage());
    await pending.enqueueAndArm("a-failing", { providerMessageId: "failing" }, 100);
    const attempted: string[] = [];
    let fails = true;
    const attempt = async (deliveryId: string) => {
      const result = await pending.attempt(deliveryId, async () => {
        attempted.push(deliveryId);
        return { terminal: !(fails && deliveryId === "a-failing") };
      });
      return result;
    };

    const running = pending.drain(attempt);
    await pending.enqueueAndArm("b-later", { providerMessageId: "later" }, 100);
    await Promise.all([running, pending.drain(attempt)]);
    expect(new Set(attempted)).toEqual(new Set(["a-failing"]));
    await expect(pending.pendingIds()).resolves.toEqual(["a-failing", "b-later"]);

    fails = false;
    attempted.length = 0;
    await pending.drain(attempt);
    expect(attempted).toEqual(["a-failing", "b-later"]);
  });

  it("fences an active attempt when all pending handoffs are cleared", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    await pending.enqueueAndArm("old-session", { providerMessageId: "old" }, 100);
    let release!: () => void;
    let markEntered!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const send = vi.fn(async () => ({ ok: true as const }));
    const attempt = pending.attempt("old-session", async () => {
      markEntered();
      await held;
      return adapterInboundResultDisposition({
        ok: true,
        reply: { deliveryId: "stale-reply", text: "Do not send" },
      }, {
        surface: { kind: "dm", id: "old-chat" },
        providerMessageId: "old",
      });
    }, send);

    await entered;
    await expect(pending.clear()).resolves.toBe(1);
    release();
    await expect(attempt).resolves.toEqual({ state: "completed" });
    expect(send).not.toHaveBeenCalled();
    await expect(pending.pendingIds()).resolves.toEqual([]);
  });

  it("persists normalized responses before retrying provider delivery", async () => {
    const storage = new MemoryStorage();
    const first = ledger(storage);
    const surface = { kind: "dm" as const, id: "chat-1" };
    await first.enqueueAndArm("provider-6", { providerMessageId: "provider-6" }, 100);

    const enterKernel = vi.fn(async () => adapterInboundResultDisposition({
      ok: true,
      reply: { deliveryId: "reply-6", text: "Try again" },
    }, { surface, providerMessageId: "provider-6" }));
    const send = vi.fn()
      .mockResolvedValueOnce({
        ok: false as const,
        error: "provider unavailable",
        retryable: true,
      })
      .mockResolvedValueOnce({ ok: true as const });

    await expect(first.attempt("provider-6", enterKernel, send)).resolves.toEqual({
      state: "pending",
      error: "provider unavailable",
    });
    expect(enterKernel).toHaveBeenCalledTimes(1);

    const restarted = ledger(storage);
    const unexpectedKernelReplay = vi.fn(async () => ({ terminal: true }));
    await expect(restarted.attempt(
      "provider-6",
      unexpectedKernelReplay,
      send,
    )).resolves.toEqual({ state: "completed" });
    expect(unexpectedKernelReplay).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toEqual(send.mock.calls[1]?.[0]);
  });

  it("persists response authorization context across provider retries", async () => {
    const storage = new MemoryStorage();
    const first = retainedLedger(storage);
    const context = { installationId: "installation-a", generation: "generation-a" };
    await first.enqueueAndArm("update:0002", { providerMessageId: "2" }, 100);
    const enterKernel = vi.fn(async () => ({
      terminal: true,
      responses: [{
        message: {
          deliveryId: "reply-2",
          surface: { kind: "dm" as const, id: "2" },
          actorId: "2",
          text: "Reply",
        },
        context,
      }],
    }));
    const send = vi.fn()
      .mockResolvedValueOnce({ ok: false as const, error: "retry", retryable: true })
      .mockResolvedValueOnce({ ok: true as const });

    await expect(first.attempt("update:0002", enterKernel, send)).resolves.toEqual({
      state: "pending",
      error: "retry",
    });
    await expect(retainedLedger(storage).attempt(
      "update:0002",
      vi.fn(async () => ({ terminal: false })),
      send,
    )).resolves.toEqual({ state: "completed" });
    expect(enterKernel).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([
      [expect.objectContaining({ deliveryId: "reply-2" }), context],
      [expect.objectContaining({ deliveryId: "reply-2" }), context],
    ]);
  });

  it("retains completed ids against provider replay until they expire", async () => {
    const storage = new MemoryStorage();
    const clock = vi.spyOn(Date, "now").mockReturnValue(10_000);
    try {
      const first = retainedLedger(storage);
      expect(await first.isRecorded("update:0003")).toBe(false);
      await first.enqueueAndArm("update:0003", { providerMessageId: "original" }, 100);
      expect(await first.isRecorded("update:0003")).toBe(true);
      const deliver = vi.fn(async () => ({ terminal: true }));
      await expect(first.attempt("update:0003", deliver)).resolves.toEqual({
        state: "completed",
      });

      await retainedLedger(storage).enqueueAndArm(
        "update:0003",
        { providerMessageId: "replay" },
        100,
      );
      const replay = vi.fn(async () => ({ terminal: true }));
      await expect(retainedLedger(storage).attempt("update:0003", replay)).resolves.toEqual({
        state: "completed",
      });
      expect(replay).not.toHaveBeenCalled();
      expect(await retainedLedger(storage).isRecorded("update:0003")).toBe(true);

      clock.mockReturnValue(11_001);
      expect(await retainedLedger(storage).isRecorded("update:0003")).toBe(false);
      await retainedLedger(storage).enqueueAndArm(
        "update:0003",
        { providerMessageId: "after-expiry" },
        100,
      );
      await expect(retainedLedger(storage).attempt("update:0003", replay)).resolves.toEqual({
        state: "completed",
      });
      expect(replay).toHaveBeenCalledWith({ providerMessageId: "after-expiry" });
    } finally {
      clock.mockRestore();
    }
  });

  it("reclaims the oldest completed id before admitting new provider work", async () => {
    const storage = new MemoryStorage();
    const pending = retainedLedger(storage);
    const clock = vi.spyOn(Date, "now");
    try {
      for (let index = 1; index <= 4; index += 1) {
        clock.mockReturnValue(10_000 + index);
        const deliveryId = `update:000${index}`;
        await pending.enqueueAndArm(deliveryId, { providerMessageId: deliveryId }, 100);
        await pending.attempt(deliveryId, async () => ({ terminal: true }));
      }

      clock.mockReturnValue(10_500);
      await pending.enqueueAndArm("update:0005", { providerMessageId: "update:0005" }, 100);

      expect(storage.values.has("retained_inbound:update:0001")).toBe(false);
      expect(storage.values.has("retained_inbound:update:0002")).toBe(true);
      expect(storage.values.has("retained_inbound:update:0005")).toBe(true);
      expect([...storage.values.keys()].filter((key) => key.startsWith("retained_inbound:")))
        .toHaveLength(4);
    } finally {
      clock.mockRestore();
    }
  });

  it("rejects new provider work rather than discarding pending work at capacity", async () => {
    const storage = new MemoryStorage();
    const pending = retainedLedger(storage);
    for (let index = 1; index <= 4; index += 1) {
      const deliveryId = `update:000${index}`;
      await pending.enqueueAndArm(deliveryId, { providerMessageId: deliveryId }, 100);
    }

    await expect(pending.enqueueAndArm(
      "update:0005",
      { providerMessageId: "update:0005" },
      100,
    )).rejects.toThrow("Inbound delivery ledger is at capacity");
    expect(storage.values.has("retained_inbound:update:0001")).toBe(true);
    expect(storage.values.has("retained_inbound:update:0005")).toBe(false);
  });

  it("can order pending provider ids by their stable key", async () => {
    const storage = new MemoryStorage();
    const pending = retainedLedger(storage);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000);
    try {
      await pending.enqueueAndArm("update:0003", { providerMessageId: "3" }, 100);
      await pending.enqueueAndArm("update:0001", { providerMessageId: "1" }, 100);
      await pending.enqueueAndArm("update:0002", { providerMessageId: "2" }, 100);
      await expect(pending.pendingIds()).resolves.toEqual([
        "update:0001",
        "update:0002",
        "update:0003",
      ]);
    } finally {
      clock.mockRestore();
    }
  });

  it("attempts every response in a retry round", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    await pending.enqueueAndArm("provider-multi", {
      providerMessageId: "provider-multi",
    }, 100);
    const send = vi.fn(async (message: { deliveryId: string }) =>
      message.deliveryId === "first-multi"
        ? {
            ok: false as const,
            error: "first unavailable",
            retryable: true,
          }
        : { ok: true as const }
    );
    const surface = { kind: "dm" as const, id: "chat-multi" };

    await expect(pending.attempt("provider-multi", async () => ({
      terminal: true,
      responses: [
        { message: { deliveryId: "first-multi", surface, text: "First" } },
        { message: { deliveryId: "reply-multi", surface, text: "Reply too" } },
      ],
    }), send)).resolves.toEqual({
      state: "pending",
      error: "first unavailable",
    });
    expect(send.mock.calls.map(([message]) => message.deliveryId)).toEqual([
      "first-multi",
      "reply-multi",
    ]);
  });

  it("drops an expired response without calling the provider", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    const send = vi.fn(async () => ({ ok: true as const }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await pending.enqueueAndArm("provider-7", { providerMessageId: "provider-7" }, 100);

    try {
      await expect(pending.attempt("provider-7", async () => ({
        terminal: true,
        responses: [{
          message: { deliveryId: "sensitive-pairing-id", surface: { kind: "dm" as const, id: "chat-7" }, text: "Pair with SENSITIVE-CODE" },
          expiresAt: 0,
        }],
      }), send)).resolves.toEqual({ state: "completed" });
      expect(send).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(JSON.stringify({
        component: "adapter",
        event: "inbound_response_expired",
      }));
      expect(JSON.stringify(warn.mock.calls)).not.toContain("SENSITIVE");
    } finally {
      warn.mockRestore();
    }
  });

  it("does not log provider error details for a terminal response rejection", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await pending.enqueueAndArm("provider-private-error", {
      providerMessageId: "provider-private-error",
    }, 100);

    try {
      await expect(pending.attempt("provider-private-error", async () =>
        adapterInboundResultDisposition({
          ok: true,
          reply: { deliveryId: "private-reply-id", text: "Reply" },
        }, {
          surface: { kind: "dm", id: "private-chat-id" },
          providerMessageId: "provider-private-error",
        }), async () => ({
          ok: false as const,
          error: "authorization: Bearer private-token",
        }))).resolves.toEqual({ state: "completed" });
      expect(warn).toHaveBeenCalledWith(JSON.stringify({
        component: "adapter",
        event: "inbound_response_rejected",
      }));
      expect(JSON.stringify(warn.mock.calls)).not.toContain("private-");
    } finally {
      warn.mockRestore();
    }
  });

  it("does not exceed ten response attempts after a cleanup crash", async () => {
    const storage = new MemoryStorage();
    const pending = ledger(storage);
    const enterKernel = vi.fn(async () => adapterInboundResultDisposition({
      ok: true,
      reply: { deliveryId: "reply-8", text: "Bounded retry" },
    }, {
      surface: { kind: "dm", id: "chat-8" },
      providerMessageId: "provider-8",
    }));
    const send = vi.fn(async () => ({
      ok: false as const,
      error: "provider unavailable",
      retryable: true,
    }));
    await pending.enqueueAndArm("provider-8", { providerMessageId: "provider-8" }, 100);

    for (let attempt = 1; attempt < 10; attempt += 1) {
      await expect(pending.attempt("provider-8", enterKernel, send)).resolves.toEqual(
        { state: "pending", error: "provider unavailable" },
      );
    }
    storage.failNextDelete = true;
    await expect(pending.attempt("provider-8", enterKernel, send))
      .rejects.toThrow("simulated crash before local acknowledgement");

    const restarted = ledger(storage);
    await expect(restarted.attempt("provider-8", enterKernel, send)).resolves.toEqual({
      state: "completed",
    });
    expect(enterKernel).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(10);
    await expect(restarted.pendingIds()).resolves.toEqual([]);
  });
});

describe("adapterInboundRequiresPairing", () => {
  it("requests fresh pairing only when the Kernel has no current link", () => {
    expect(adapterInboundRequiresPairing({ ok: true, droppedReason: "pairing_required" })).toBe(true);
    expect(adapterInboundRequiresPairing({ ok: true, droppedReason: "revoked_identity" })).toBe(true);
    expect(adapterInboundRequiresPairing({ ok: true, droppedReason: "revoked_identity", replayed: "completed" })).toBe(true);
    expect(adapterInboundRequiresPairing({ ok: true, challenge: {
      deliveryId: "challenge", code: "CODE", prompt: "Connect", expiresAt: 123,
    } })).toBe(true);
    expect(adapterInboundRequiresPairing({ ok: true, droppedReason: "stale_route_generation" })).toBe(false);
    expect(adapterInboundRequiresPairing({ ok: true, droppedReason: "unlinked_actor" })).toBe(false);
    expect(adapterInboundRequiresPairing({ ok: true, droppedReason: "revoked_identity", replayed: "in_progress" })).toBe(false);
    expect(adapterInboundRequiresPairing({ ok: false, error: "Unavailable" })).toBe(false);
  });
});

describe("adapterInboundResultDisposition", () => {
  it("normalizes stable response ids and ignores a replayed link challenge", () => {
    const surface = { kind: "dm" as const, id: "chat-1" };

    expect(adapterInboundResultDisposition({
      ok: true,
      challenge: {
        deliveryId: "challenge-1",
        code: "CODE",
        prompt: "Link this account",
        expiresAt: 123,
      },
      reply: {
        deliveryId: "reply-1",
        text: "Done",
      },
    }, {
      surface,
      providerMessageId: "provider-1",
      actorId: "provider:actor-1",
    })).toEqual({
      terminal: true,
      responses: [
        {
          message: {
            deliveryId: "reply-1",
            surface,
            actorId: "provider:actor-1",
            text: "Done",
            replyToId: "provider-1",
          },
        },
      ],
    });
    expect(adapterInboundResultDisposition({
      ok: true,
      reply: { deliveryId: "reply-2", text: "Done" },
    }, {
      surface: { kind: "dm", id: "chat-2" },
      providerMessageId: "provider-2",
    }).responses?.[0]?.message).not.toHaveProperty("actorId");
  });
});
