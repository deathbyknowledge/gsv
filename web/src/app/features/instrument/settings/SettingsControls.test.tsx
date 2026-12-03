import type { ComponentChildren, VNode } from "preact";
import { QueryClient, QueryClientProvider } from "@tanstack/preact-query";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConsoleAccount } from "../../../domain/system/consoleModels";
import {collectNodes, createTestRoot } from "../../../testing/testHarness";
import { Permissions } from "./Permissions";
import { IconButton } from "../../../components/ui/IconButton";
import { Table, type TableProps } from "../../../components/ui/Table";
import { Select, type SelectProps } from "../../../components/ui/Select";
import { MessengerConnections } from "./MessengerConnections";
import { MessengerCard } from "./messengers/MessengerCard";
import { MessengerSteps } from "./messengers/MessengerSteps";
import { MessengerPairing } from "./Telegram";

import { GatewayProvider } from "../../../services/gateway/GatewayProvider";
import { settingsGatewayFixture } from "./settingsGatewayFixture";

const account: ConsoleAccount = { uid: 1000, username: "owner", displayName: "Owner", relation: "self", runnable: false, gecos: "", capabilities: ["*"] };
function stubPage(href: string) {
  vi.stubGlobal("window", {
    location: new URL(href),
    history: { state: { gsvAppIndex: 0 }, replaceState: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
}

beforeEach(() => {
  vi.stubGlobal("document", {});
  stubPage("https://ship.example/chat/settings");
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function mount(component: () => ComponentChildren) {
  const root = createTestRoot("Settings controls");
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  let tree: ComponentChildren;
  function Harness() { tree = component(); return null; }
  await root.render(<GatewayProvider><QueryClientProvider client={cache}><Harness /></QueryClientProvider></GatewayProvider>);
  return { nodes: () => collectNodes(tree), async close() { await root.unmount(); cache.clear(); } };
}

it("keeps Slack and Discord connection controls disabled even when their adapters support pairing", async () => {
  settingsGatewayFixture();
  const screen = await mount(() => MessengerConnections({ account, active: true }));
  try {
    await vi.waitFor(() => expect(screen.nodes().filter((node) => node.type === MessengerCard)).toHaveLength(4));
    const card = (name: string) => screen.nodes().find((node) => node.type === MessengerCard && node.props.name === name)!;
    for (const name of ["Slack", "Discord"]) {
      expect(card(name).props.disabled).toBe(true);
      await act(() => card(name).props.onToggle?.());
      expect(card(name).props.expanded).toBe(false);
    }
    expect(card("WhatsApp").props.disabled).toBe(false);
  } finally { await screen.close(); }
});

it("names iMessage only where the operator offers it, and opens its setup from a link", async () => {
  settingsGatewayFixture([], ["whatsapp", "telegram", "imessage", "slack", "discord"]);
  stubPage("https://ship.example/chat/settings?section=messengers&messenger=imessage");
  const screen = await mount(() => MessengerConnections({ account, active: true }));
  try {
    await vi.waitFor(() => expect(screen.nodes().find((node) => node.type === MessengerSteps)?.props.adapter).toBe("imessage"));
    expect(screen.nodes().filter((node) => node.type === MessengerCard).map((node) => node.props.name)).toEqual(["WhatsApp", "Telegram", "iMessage", "Slack", "Discord"]);
  } finally { await screen.close(); }
});

it("opens the setup of the messenger Ship's setup link names, and only one that can connect", async () => {
  settingsGatewayFixture();
  stubPage("https://ship.example/chat/settings?section=messengers&messenger=whatsapp");
  const screen = await mount(() => MessengerConnections({ account, active: true }));
  try {
    await vi.waitFor(() => expect(screen.nodes().find((node) => node.type === MessengerSteps)?.props.adapter).toBe("whatsapp"));
  } finally { await screen.close(); }

  for (const messenger of ["slack", "nonsense"]) {
    stubPage(`https://ship.example/chat/settings?section=messengers&messenger=${messenger}`);
    const other = await mount(() => MessengerConnections({ account, active: true }));
    try {
      await vi.waitFor(() => expect(other.nodes().filter((node) => node.type === MessengerCard)).toHaveLength(4));
      expect(other.nodes().some((node) => node.type === MessengerSteps || node.type === MessengerPairing)).toBe(false);
    } finally { await other.close(); }
  }
});

it("reorders permission rules through the table and removes one before saving", async () => {
  const rules = [{ match: "fs.*", action: "ask" }, { match: "web.*", action: "auto" }];
  const gateway = settingsGatewayFixture([{ key: "users/1000/ai/tools/approval", value: JSON.stringify({ default: "ask", rules }), redacted: false }]);
  const screen = await mount(() => Permissions({ account, active: true, onDirty: () => {} }));
  try {
    // SAFETY: the rules table is the one Table node the section renders.
    const table = () => screen.nodes().find((node) => node.type === Table) as VNode<TableProps<{ rule: { match: string }; index: number }>>;
    await vi.waitFor(() => expect(table().props.rows).toHaveLength(2));
    const movingId = table().props.rowId(table().props.rows[1], 1);
    await act(() => { table().props.reorder?.onMove(1, 0); });
    const first = table().props.rows[0];
    expect(first.rule.match).toBe("web.*");
    expect(table().props.rowId(first, 0)).toBe(movingId);
    // SAFETY: the tool column renders one design-system Select for its row.
    const tool = collectNodes(table().props.columns[0].cell(first, 0)).find((node) => node.type === Select) as VNode<SelectProps>;
    expect(tool.props.selected).toBe("web.*");
    const remove = collectNodes(table().props.rowActions?.(first, 0)).find((node) => node.type === IconButton)!;
    await act(() => { remove.props.onClick?.(); });
    expect(table().props.rows).toHaveLength(1);
    // SAFETY: The form's submit handler only requires preventDefault.
    const form = screen.nodes().find((node) => node.type === "form") as VNode<{ onSubmit: (event: { preventDefault: () => void }) => void }>;
    await act(() => form.props.onSubmit({ preventDefault: () => {} }));
    await vi.waitFor(() => expect(gateway.write).toHaveBeenCalledOnce());
    expect(JSON.parse(gateway.write.mock.calls[0][0].value).rules).toEqual([rules[0]]);
  } finally { await screen.close(); }
});
