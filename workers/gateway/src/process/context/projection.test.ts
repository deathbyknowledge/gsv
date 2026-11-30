import { describe, expect, it } from "vitest";
import {
  contextProjectionFromManifest,
  contextProjectionsEqual,
  createContextProjection,
  parseContextProjection,
} from "./projection";

describe("context epoch projection", () => {
  it("retains old epochs without a language and projects later preference changes", () => {
    const before = createContextProjection({ mcpServers: [], system: { timezone: "UTC" }, skillIndexMode: "off" });
    expect(parseContextProjection(JSON.parse(JSON.stringify(before)))).toEqual(before);
    const after = createContextProjection({ mcpServers: [], system: { timezone: "UTC", language: "es-MX" }, skillIndexMode: "off" });
    expect(after.runtime.language).toBe("es-MX");
    expect(contextProjectionsEqual(before, after)).toBe(false);
  });

  it("normalizes prompt-relevant Kernel state into a deterministic snapshot", () => {
    const projection = createContextProjection({
      targets: [
        {
          id: " node-b ",
          label: "Work\nLaptop",
          description: "Trusted by the user",
          platform: " linux ",
          implements: ["shell.exec", "fs.read", "shell.exec"],
        },
        {
          id: "node-a",
          implements: ["net.fetch"],
        },
      ],
      mcpServers: ["Search", "Calendar", "Search"],
      system: { timezone: "Europe/Amsterdam" },
      skillIndexMode: "summary",
      skillIndex: [{
        id: "research",
        name: "Research",
        description: "Search\nand synthesize.",
        source: { kind: "home", label: " home ", writable: true },
      }],
    }, new Date("2026-08-28T12:00:00Z"));

    expect(projection).toEqual({
      version: 1,
      runtime: { date: "Friday, 2026-08-28", timezone: "Europe/Amsterdam" },
      targets: [
        { id: "node-a", implements: ["net.fetch"] },
        {
          id: "node-b",
          label: "Work Laptop",
          description: "Trusted by the user",
          platform: "linux",
          implements: ["fs.read", "shell.exec"],
        },
      ],
      mcpServers: ["Calendar", "Search"],
      skills: {
        mode: "summary",
        entries: [{
          id: "research",
          description: "Search and synthesize.",
        }],
      },
    });
    expect(contextProjectionFromManifest({
      version: 2,
      contextProjection: projection,
    })).toEqual(projection);
  });

  it("keeps the managed mailbox as a trailing optional fact", () => {
    const base = {
      mcpServers: [],
      system: { timezone: "UTC" },
      skillIndexMode: "off" as const,
      skillIndex: [],
      targets: [],
    };
    const without = createContextProjection({ ...base, mailbox: null });
    expect(without).not.toHaveProperty("mailbox");
    // A projection stored before the fact existed equals one for an installation without a mailbox.
    const legacy = contextProjectionFromManifest({
      version: 2,
      contextProjection: {
        version: 1,
        runtime: without.runtime,
        targets: [],
        mcpServers: [],
        skills: { mode: "off", entries: [] },
      },
    });
    expect(legacy && contextProjectionsEqual(legacy, without)).toBe(true);

    const withMailbox = createContextProjection({ ...base, mailbox: { address: " hank@gsv.space\n" } });
    expect(withMailbox.mailbox).toEqual({ address: "hank@gsv.space" });
    expect(Object.keys(withMailbox).at(-1)).toBe("mailbox");
    expect(contextProjectionsEqual(withMailbox, without)).toBe(false);
    const reparsed = contextProjectionFromManifest({ version: 2, contextProjection: withMailbox });
    expect(reparsed).toEqual(withMailbox);
    expect(reparsed && contextProjectionsEqual(reparsed, withMailbox)).toBe(true);
    expect(createContextProjection({ ...base, mailbox: { address: "   " } })).not.toHaveProperty("mailbox");
  });

  it("keeps the Ship's address as an optional fact before the mailbox", () => {
    const base = { mcpServers: [], system: { timezone: "UTC" }, skillIndexMode: "off" as const, skillIndex: [], targets: [] };
    const ship = { handle: "hank", origin: "https://hank.ship.space", domain: "ship.space" };
    const without = createContextProjection({ ...base, ship: null, mailbox: null });
    expect(without).not.toHaveProperty("ship");
    const withBoth = createContextProjection({ ...base, ship, mailbox: { address: "hank@ship.space" } });
    expect(withBoth.ship).toEqual(ship);
    expect(Object.keys(withBoth).slice(-2)).toEqual(["ship", "mailbox"]);
    expect(contextProjectionsEqual(withBoth, without)).toBe(false);
    const reparsed = contextProjectionFromManifest({ version: 2, contextProjection: withBoth });
    expect(reparsed && contextProjectionsEqual(reparsed, withBoth)).toBe(true);
    expect(createContextProjection({ ...base, ship: { ...ship, domain: " " }, mailbox: null })).not.toHaveProperty("ship");
  });

  it("falls back to UTC and compares normalized snapshots exactly", () => {
    const input = {
      targets: [],
      mcpServers: [],
      system: { timezone: "not/a-timezone" },
      skillIndex: [],
      skillIndexMode: "off" as const,
    };
    const first = createContextProjection(input, new Date("2026-08-28T23:59:59Z"));
    const second = createContextProjection(input, new Date("2026-08-29T00:00:00Z"));

    expect(first.runtime).toEqual({ date: "Friday, 2026-08-28", timezone: "UTC" });
    expect(contextProjectionsEqual(first, first)).toBe(true);
    expect(contextProjectionsEqual(first, second)).toBe(false);
    expect(contextProjectionFromManifest({ version: 1 })).toBeNull();
  });

  it("names the weekday of the date in the owner's timezone", () => {
    const at = (timezone: string, now: string) => createContextProjection(
      { mcpServers: [], system: { timezone }, skillIndexMode: "off" },
      new Date(now),
    ).runtime.date;

    expect(at("UTC", "2026-10-30T12:00:00Z")).toBe("Friday, 2026-10-30");
    // The same moment is a different day on either side of UTC.
    expect(at("UTC", "2026-10-30T23:30:00Z")).toBe("Friday, 2026-10-30");
    expect(at("Asia/Tokyo", "2026-10-30T23:30:00Z")).toBe("Saturday, 2026-10-31");
    expect(at("UTC", "2026-10-31T02:00:00Z")).toBe("Saturday, 2026-10-31");
    expect(at("America/Los_Angeles", "2026-10-31T02:00:00Z")).toBe("Friday, 2026-10-30");
    expect(at("not/a-timezone", "2026-10-30T12:00:00Z")).toBe("Friday, 2026-10-30");
  });

  it("retains the last observed skills when catalog refresh is unavailable", () => {
    const fallback = {
      mode: "summary" as const,
      entries: [{ id: "research", description: "Gather sources" }],
    };
    const projection = createContextProjection({
      targets: [],
      mcpServers: ["Calendar"],
      system: { timezone: "UTC" },
      skillIndexMode: "summary",
    }, new Date("2026-08-28T12:00:00Z"), { skills: fallback, targets: [] });

    expect(projection.mcpServers).toEqual(["Calendar"]);
    expect(projection.skills).toEqual(fallback);
    expect(projection.skills).not.toBe(fallback);
    expect(projection.skills.entries[0]).not.toBe(fallback.entries[0]);
  });

  it("keeps the last observed home skills beside the built-ins when homes cannot be read", () => {
    const now = new Date("2026-08-28T12:00:00Z");
    const system = { kind: "system" as const, label: "system", writable: false };
    const home = { kind: "home" as const, label: "user", writable: true };
    const memory = { id: "memory", name: "memory", description: "Remember things", source: system };
    const research = { id: "research", name: "research", description: "Gather sources", source: home };
    const base = { targets: [], mcpServers: [], system: { timezone: "UTC" }, skillIndexMode: "summary" as const };
    const observed = createContextProjection({ ...base, skillIndex: [memory, research] }, now);

    const unread = createContextProjection({
      ...base, skillIndex: [{ ...memory, description: "Remember more" }], skillIndexPartial: true,
    }, now, observed);
    expect(unread.skills.entries).toEqual([
      { id: "memory", description: "Remember more" },
      { id: "research", description: "Gather sources" },
    ]);

    const recovered = createContextProjection({ ...base, skillIndex: [memory] }, now, unread);
    expect(recovered.skills.entries).toEqual([{ id: "memory", description: "Remember things" }]);

    const first = createContextProjection({ ...base, skillIndex: [memory], skillIndexPartial: true }, now, { targets: [] });
    expect(first.skills.entries).toEqual([{ id: "memory", description: "Remember things" }]);

    const off = createContextProjection({ ...base, skillIndex: [], skillIndexMode: "off" }, now, observed);
    expect(off.skills).toEqual({ mode: "off", entries: [] });
  });

  it("retains targets through failed discovery and recovery but accepts a confirmed removal", () => {
    const now = new Date("2026-08-28T12:00:00Z");
    const snapshot = {
      targets: [{ id: "slack-target:workspace", implements: ["shell.exec"] }],
      mcpServers: ["Search"],
      system: { timezone: "UTC" },
      skillIndexMode: "off" as const,
    };
    const initial = createContextProjection(snapshot, now);
    const unavailable = createContextProjection({ ...snapshot, targets: undefined }, now, initial);
    const recovered = createContextProjection(snapshot, now, unavailable);
    const removed = createContextProjection({ ...snapshot, targets: [] }, now, recovered);

    expect(unavailable).toEqual(initial);
    expect(unavailable.targets).not.toBe(initial.targets);
    expect(recovered).toEqual(initial);
    expect(removed.targets).toEqual([]);
    expect(contextProjectionsEqual(recovered, removed)).toBe(false);

    const otherChanges = createContextProjection({
      ...snapshot,
      targets: undefined,
      mcpServers: ["Calendar"],
    }, new Date("2026-08-29T12:00:00Z"), initial);
    expect(otherChanges.targets).toEqual(initial.targets);
    expect(otherChanges.mcpServers).toEqual(["Calendar"]);
    expect(otherChanges.runtime.date).toBe("Saturday, 2026-08-29");
  });

  it("starts an unreadable skill catalog in its configured mode without inventing skills", () => {
    const projection = createContextProjection({
      mcpServers: [],
      system: { timezone: "UTC" },
      skillIndexMode: "names",
    }, new Date("2026-08-28T12:00:00Z"), { targets: [{ id: "laptop", implements: ["shell.exec"] }] });

    expect(projection.skills).toEqual({ mode: "names", entries: [] });
    expect(projection.targets).toMatchObject([{ id: "laptop" }]);
  });

  it("starts an unavailable target catalog without inventing a prior target", () => {
    const projection = createContextProjection({
      mcpServers: [],
      system: { timezone: "UTC" },
      skillIndexMode: "off",
    });
    expect(projection.targets).toEqual([]);
  });
});
