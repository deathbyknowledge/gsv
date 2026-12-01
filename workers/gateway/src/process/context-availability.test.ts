import type { AiContextResult } from "@humansandmachines/gsv/protocol";
import { describe, expect, it, vi } from "vitest";
import { createContextProjection } from "./context/projection";
import {
  initProcess, responsibilityKernelResult, ROOT_IDENTITY, runInProcess, terminalTestConfig,
} from "./do-test-harness";
import type { RunTickContextState } from "./internal/contracts";

describe("Process target availability", () => {
  it("keeps its durable target projection through failed discovery and emits only confirmed changes", async () => {
    const pid = "target-availability-recovery";
    const stub = await initProcess(pid, ROOT_IDENTITY, { register: false });
    await runInProcess(stub, async (process) => {
      process.kernel.kernelRpc = vi.fn(async (call: string) => {
        const result = responsibilityKernelResult(call);
        if (result) return result;
        throw new Error(`unexpected Kernel call: ${call}`);
      });
      const changed = vi.spyOn(process.signals, "changed").mockResolvedValue(undefined);
      const config = {
        ...terminalTestConfig(pid),
        generationTimeoutMs: 30_000,
        capabilities: ["*"],
        systemContextFiles: [],
      };
      const snapshot: AiContextResult = {
        targets: [{ id: "slack-target:workspace", label: "Slack", implements: ["shell.exec"] }],
        mcpServers: [],
        systemContextFiles: [],
        system: { timezone: "UTC" },
        skillIndexMode: "off",
        skillIndex: [],
        mailbox: null,
      };
      const state: RunTickContextState = {
        run: {
          runId: "availability-initial",
          config,
          devices: snapshot.targets,
          mcpServers: [],
          tools: [],
          approvalPolicy: { default: "auto", rules: [] },
        },
        activeConfig: config,
        tools: [],
        workTools: [],
        context: { systemPrompt: "", messages: [] },
        contextState: null,
        autoCompactionPressure: null,
      };
      process.runs.active = state.run;
      const initial = await process.history.ensureContextEpoch(
        state.run.runId, state.run, config, snapshot, createContextProjection(snapshot),
      );
      const refresh = vi.spyOn(process.settings, "resolveAiContext");

      try {
        // A later run starts without the previously discovered targets in its run state.
        state.run = { ...state.run, runId: "availability-next", devices: [], systemPrompt: undefined };
        process.runs.active = state.run;
        refresh.mockResolvedValue({ ...snapshot, targets: undefined });
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);
        expect(state.run.devices).toEqual(snapshot.targets);
        expect(process.store.epochs.getLiveContextEpoch().observedProjection.targets).toEqual(snapshot.targets);
        expect(process.store.messages.getMessages()).toHaveLength(0);

        refresh.mockResolvedValue(snapshot);
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);
        expect(process.store.messages.getMessages()).toHaveLength(0);

        refresh.mockResolvedValue({ ...snapshot, targets: [] });
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);
        expect(state.run.devices).toEqual([]);
        expect(process.store.messages.getMessages()).toHaveLength(1);
        expect(process.store.messages.getMessages()[0].content).toContain("- Removed: `slack-target:workspace`");

        refresh.mockResolvedValue({ ...snapshot, targets: undefined });
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);
        expect(state.run.devices).toEqual([]);
        expect(process.store.messages.getMessages()).toHaveLength(1);

        refresh.mockResolvedValue(snapshot);
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);
        const messages = process.store.messages.getMessages();
        expect(messages).toHaveLength(2);
        expect(messages[1].content).toContain("- Added: `slack-target:workspace`");
        expect(process.store.epochs.getLiveContextEpoch().id).toBe(initial.id);
        expect(process.store.epochs.getLiveContextEpoch().systemPrompt).toBe(initial.systemPrompt);

        // An epoch observed before the installation had a mailbox learns the address once, in place.
        const withMailbox = { ...snapshot, mailbox: { address: "hank@gsv.space" } };
        refresh.mockResolvedValue(withMailbox);
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);
        expect(process.store.messages.getMessages()).toHaveLength(3);
        expect(process.store.messages.getMessages()[2].content).toContain('- Address: "hank@gsv.space"');
        expect(process.store.epochs.getLiveContextEpoch().observedProjection.mailbox).toEqual({ address: "hank@gsv.space" });
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);
        expect(process.store.messages.getMessages()).toHaveLength(3);
        expect(process.store.epochs.getLiveContextEpoch().id).toBe(initial.id);
      } finally {
        refresh.mockRestore();
        changed.mockRestore();
      }
    });
  });

  it("reports a date stored before the weekday once, in place", async () => {
    const pid = "date-availability-weekday";
    const stub = await initProcess(pid, ROOT_IDENTITY, { register: false });
    await runInProcess(stub, async (process) => {
      process.kernel.kernelRpc = vi.fn(async (call: string) => {
        const result = responsibilityKernelResult(call);
        if (result) return result;
        throw new Error(`unexpected Kernel call: ${call}`);
      });
      const changed = vi.spyOn(process.signals, "changed").mockResolvedValue(undefined);
      const systemContextFiles = [{ name: "00-runtime.md", text: "Date: {{current.date}}" }];
      const config = {
        ...terminalTestConfig(pid),
        generationTimeoutMs: 30_000,
        capabilities: ["*"],
        systemContextFiles,
      };
      const snapshot: AiContextResult = {
        targets: [],
        mcpServers: [],
        systemContextFiles,
        system: { timezone: "UTC" },
        skillIndexMode: "off",
        skillIndex: [],
        mailbox: null,
      };
      const state: RunTickContextState = {
        run: {
          runId: "date-weekday",
          config,
          devices: [],
          mcpServers: [],
          tools: [],
          approvalPolicy: { default: "auto", rules: [] },
        },
        activeConfig: config,
        tools: [],
        workTools: [],
        context: { systemPrompt: "", messages: [] },
        contextState: null,
        autoCompactionPressure: null,
      };
      process.runs.active = state.run;
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-30T12:00:00Z") });
      const refresh = vi.spyOn(process.settings, "resolveAiContext").mockResolvedValue(snapshot);

      try {
        const projection = createContextProjection(snapshot);
        const initial = await process.history.ensureContextEpoch(state.run.runId, state.run, config, snapshot, {
          ...projection,
          runtime: { ...projection.runtime, date: "2026-10-30" },
        });

        await process.run.refreshRunTickContextEpoch(state.run.runId, state);
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);

        const messages = process.store.messages.getMessages();
        expect(messages).toHaveLength(1);
        expect(messages[0].content).toContain("Runtime:\n- Current date: Friday, 2026-10-30\n");
        expect(messages[0].content).not.toContain("Accessible targets:");
        const live = process.store.epochs.getLiveContextEpoch();
        expect(live.id).toBe(initial.id);
        expect(live.systemPrompt).toBe(initial.systemPrompt);
        expect(live.systemPrompt).toContain("Date: 2026-10-30");
        expect(live.observedProjection.runtime.date).toBe("Friday, 2026-10-30");
        expect(process.store.epochs.listContextEpochs()).toHaveLength(1);
      } finally {
        vi.useRealTimers();
        refresh.mockRestore();
        changed.mockRestore();
      }
    });
  });
});

describe("Process skill availability", () => {
  it("starts the epoch after a compaction with the home skills it last observed", async () => {
    const pid = "skill-availability-compaction";
    const stub = await initProcess(pid, ROOT_IDENTITY, { register: false });
    await runInProcess(stub, async (process) => {
      process.kernel.kernelRpc = vi.fn(async (call: string) => {
        const result = responsibilityKernelResult(call);
        if (result) return result;
        throw new Error(`unexpected Kernel call: ${call}`);
      });
      const changed = vi.spyOn(process.signals, "changed").mockResolvedValue(undefined);
      const config = {
        ...terminalTestConfig(pid),
        generationTimeoutMs: 30_000,
        capabilities: ["*"],
        systemContextFiles: [],
      };
      const memory = {
        id: "memory", name: "memory", description: "Remember things",
        source: { kind: "system" as const, label: "system", writable: false },
      };
      const research = {
        id: "research", name: "research", description: "Gather sources",
        source: { kind: "home" as const, label: "user", writable: true },
      };
      const snapshot: AiContextResult = {
        targets: [],
        mcpServers: [],
        systemContextFiles: [],
        system: { timezone: "UTC" },
        skillIndexMode: "summary",
        skillIndex: [memory, research],
        ship: null,
        mailbox: null,
      };
      const state: RunTickContextState = {
        run: {
          runId: "skills-initial",
          config,
          devices: [],
          mcpServers: [],
          tools: [],
          approvalPolicy: { default: "auto", rules: [] },
        },
        activeConfig: config,
        tools: [],
        workTools: [],
        context: { systemPrompt: "", messages: [] },
        contextState: null,
        autoCompactionPressure: null,
      };
      process.runs.active = state.run;
      const first = await process.history.ensureContextEpoch(
        state.run.runId, state.run, config, snapshot, createContextProjection(snapshot),
      );
      expect(first.systemPrompt).toContain("<name>research</name>");
      process.store.epochs.closeLiveContextEpoch("compaction", Date.now());
      const refresh = vi.spyOn(process.settings, "resolveAiContext")
        .mockResolvedValue({ ...snapshot, skillIndex: [memory], skillIndexPartial: true });

      try {
        state.run = { ...state.run, runId: "skills-next", systemPrompt: undefined };
        process.runs.active = state.run;
        await process.run.refreshRunTickContextEpoch(state.run.runId, state);

        const live = process.store.epochs.getLiveContextEpoch();
        expect(live.id).not.toBe(first.id);
        expect(live.systemPrompt).toContain("<name>memory</name>");
        expect(live.systemPrompt).toContain("<name>research</name>");
      } finally {
        refresh.mockRestore();
        changed.mockRestore();
      }
    });
  });
});
