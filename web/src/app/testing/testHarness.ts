import type { ComponentChild, ComponentChildren, VNode } from "preact";
import { isValidElement, render } from "preact";
import { act } from "preact/test-utils";
import { z } from "zod";
import type { ConnectFlowDef, ConnectNav } from "../components/connect-flow/connectFlowTypes";
import type { ConsoleAdapter, ConsoleAdapterAccount } from "../domain/system/consoleModels";
import type { ProfilePicture } from "../features/instrument/people/profilePicture";

export type TestNodeProps = {
  "aria-label"?: string;
  "aria-checked"?: boolean;
  "aria-expanded"?: boolean;
  expanded?: boolean;
  primary?: boolean;
  onToggle?: () => void;
  "aria-current"?: string;
  "aria-keyshortcuts"?: string;
  blurb?: string;
  action?: string;
  info?: string;
  name?: string;
  onAction?: () => void;
  active?: boolean;
  adapter?: string;
  completeError?: boolean;
  completing?: boolean;
  dataAttrs?: Record<`data-${string}`, string | number | boolean>;
  onClose?: () => void;
  onComplete?: () => Promise<void>;
  onConnected?: () => void;
  linked?: boolean;
  links?: readonly object[];
  onRefreshLinks?: () => void;
  onFinish?: () => void;
  onChoose?: (picture: ProfilePicture) => void;
  ownerUid?: number;
  selected?: boolean;
  boxed?: boolean;
  children?: ComponentChildren;
  class?: string;
  disabled?: boolean;
  hidden?: boolean;
  href?: string;
  id?: string;
  label?: string;
  labelInfo?: string;
  message?: string;
  onChange?: (value: string) => void;
  onfocusout?: (event: { relatedTarget: EventTarget | null; currentTarget: { contains(node: EventTarget): boolean } }) => void;
  onClick?: () => void | Promise<void>;
  onPointerDown?: () => void;
  role?: string;
  status?: string;
  sub?: string;
  text?: string;
  title?: string;
  tone?: string;
  url?: string;
  value?: string;
  variant?: string;
};

export type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

export function consoleAdapterAccount(adapter: string, accountId: string): ConsoleAdapterAccount {
  return {
    adapter,
    accountId,
    connected: true,
    authenticated: true,
    mode: adapter === "whatsapp" ? "websocket" : "bot",
    lastActivity: null,
    error: "",
    extra: {},
  };
}

export function availableConsoleAdapter(
  adapter: string,
  accounts: ConsoleAdapterAccount[] = [],
): ConsoleAdapter {
  return {
    adapter,
    available: true,
    supportsConnect: true,
    supportsDisconnect: true,
    supportsSend: true,
    supportsStatus: true,
    supportsActivity: true,
    supportsPairing: false,
    enabled: true,
    canLink: false,
    accounts,
  };
}

function fakeContainer(owner: string): Element {
  const container: Partial<Element> = {
    nodeType: 1,
    namespaceURI: "http://www.w3.org/1999/xhtml",
    firstChild: null,
    insertBefore: () => {
      throw new Error(`${owner} must not render DOM nodes`);
    },
    removeChild: () => {
      throw new Error(`${owner} must not render DOM nodes`);
    },
  };
  // SAFETY: Preact only exercises the explicitly implemented container
  // members before these tests reject any attempted DOM insertion.
  return container as Element;
}

export function createTestRoot(owner: string) {
  const container = fakeContainer(owner);
  return {
    async render(node: ComponentChild): Promise<void> {
      await act(() => {
        render(node, container);
      });
    },
    async unmount(): Promise<void> {
      await act(() => {
        render(null, container);
      });
    },
  };
}

export const unusedConnectNav: ConnectNav = {
  onBack: () => undefined,
  onNext: () => undefined,
  goTo: () => undefined,
  isFirst: false,
  isLast: false,
};

export function collectNodes(value: ComponentChildren): Array<VNode<TestNodeProps>> {
  const nodes: Array<VNode<TestNodeProps>> = [];
  const visit = (child: ComponentChildren): void => {
    if (Array.isArray(child)) {
      child.forEach(visit);
      return;
    }
    if (!isValidElement(child)) {
      return;
    }
    // SAFETY: The harness replaces rendered components with TestNodeProps fixtures.
    const node = child as VNode<TestNodeProps>;
    nodes.push(node);
    visit(node.props.children);
  };
  visit(value);
  return nodes;
}

export function collectText(value: ComponentChildren): string {
  if (Array.isArray(value)) {
    return value.map(collectText).filter(Boolean).join(" ");
  }
  const primitive = z.union([z.string(), z.number()]).safeParse(value);
  if (primitive.success) {
    return String(primitive.data);
  }
  if (!isValidElement(value)) {
    return "";
  }
  // SAFETY: The harness replaces rendered components with TestNodeProps fixtures.
  const node = value as VNode<TestNodeProps>;
  return collectText(node.props.children);
}

export function nodeWithLabel(
  nodes: Array<VNode<TestNodeProps>>,
  label: string,
): VNode<TestNodeProps> {
  const node = nodes.find((candidate) => candidate.props.label === label);
  if (!node) {
    throw new Error(`Could not find ${label}`);
  }
  return node;
}

export function flowStepNodes(
  flow: ConnectFlowDef,
  step: number | string,
): Array<VNode<TestNodeProps>> {
  const numericStep = z.number().int().safeParse(step);
  const match = numericStep.success
    ? flow.steps[numericStep.data]
    : flow.steps.find((candidate) => candidate.key === step);
  if (!match) {
    throw new Error(`The connect flow has no step ${step}`);
  }
  return collectNodes(match.render(unusedConnectNav));
}
