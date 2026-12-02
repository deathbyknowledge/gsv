import type { AppHistoryState } from "../../../services/navigation/appNavigation";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestRoot } from "../../../testing/testHarness";
import { peoplePath, readPeopleRoute, usePeopleRoute } from "./peopleNavigation";

afterEach(() => vi.unstubAllGlobals());

describe("People destinations", () => {
  it.each([
    { view: "inbox" as const, contactId: "contact/one+two", archived: true },
    { view: "requests" as const, requestId: "request-one", direction: "outgoing" as const, history: true },
    { view: "profile" as const, edit: false },
    { view: "profile" as const, edit: true, focusBio: false },
    { view: "profile" as const, edit: true, focusBio: true },
    { view: "contacts" as const },
  ])("restores a linked destination: %o", (route) => {
    const url = new URL(peoplePath(route), "https://ship.example");
    expect(url.pathname).toBe("/people");
    expect(readPeopleRoute(url.search)).toMatchObject(route);
  });

  it("retains the inactive view and restores browser history without navigating or losing its selection", async () => {
    let url = new URL("https://ship.example/people?contact=first");
    const events = new EventTarget();
    let state: AppHistoryState | null = null;
    const pushState = vi.fn((next: AppHistoryState, _unused: string, destination: string) => { state = next; url = new URL(destination); });
    const replaceState = vi.fn((next: AppHistoryState, _unused: string, destination: string) => { state = next; url = new URL(destination); });
    vi.stubGlobal("document", { querySelector: () => null });
    vi.stubGlobal("window", {
      get location() { return url; }, history: { pushState, replaceState, get state() { return state; } },
      addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
    });
    const visit = (path: string) => { url = new URL(path, url); events.dispatchEvent(new Event("popstate")); };
    const root = createTestRoot("People navigation");
    let current: ReturnType<typeof usePeopleRoute> | undefined;
    function Probe() { current = usePeopleRoute(); return null; }
    try {
      await root.render(<Probe />);
      await act(() => current![1]({ view: "profile" }));
      expect(current![0].view).toBe("profile");
      await act(() => visit("/chat"));
      expect(current![0].view).toBe("profile");
      await act(() => current![1]({ view: "inbox", contactId: "completed-while-away" }));
      expect(window.location.pathname).toBe("/chat");
      await act(() => visit("/people?contact=first"));
      expect(current![0]).toMatchObject({ view: "inbox", contactId: "first" });
      await act(() => visit("/people"));
      expect(current![0].contactId).toBeNull();
      expect(pushState).toHaveBeenCalledTimes(1);
    } finally { await root.unmount(); }
  });

  function historyWindow(start: string, phone: boolean) {
    let url = new URL(start, "https://ship.example");
    const events = new EventTarget();
    let state: AppHistoryState | null = null;
    const entries: string[] = [];
    const pushState = vi.fn((next: AppHistoryState, _unused: string, destination: string) => { state = next; entries.push(url.href); url = new URL(destination); });
    const replaceState = vi.fn((next: AppHistoryState, _unused: string, destination: string) => { state = next; url = new URL(destination); });
    const back = vi.fn();
    const container = { clientWidth: phone ? 375 : 1024 };
    let resized = () => {};
    vi.stubGlobal("document", { querySelector: () => container });
    vi.stubGlobal("ResizeObserver", class { constructor(changed: () => void) { resized = changed; } observe() {} disconnect() {} });
    vi.stubGlobal("window", {
      get location() { return url; }, history: { pushState, replaceState, back, get state() { return state; } },
      addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
    });
    return { entries, pushState, replaceState, back, resize: (width: number) => { container.clientWidth = width; resized(); }, path: () => `${url.pathname}${url.search}` };
  }

  it("steps back to the list a conversation was opened from, so the back control and the back gesture agree", async () => {
    const history = historyWindow("/people", true);
    const root = createTestRoot("People back");
    let current: ReturnType<typeof usePeopleRoute> | undefined;
    function Probe() { current = usePeopleRoute(); return null; }
    try {
      await root.render(<Probe />);
      await act(() => current![1]({ contactId: "first" }));
      expect(history.path()).toBe("/people?contact=first");
      expect(history.entries).toEqual(["https://ship.example/people"]);
      await act(() => current![2]());
      expect(history.back).toHaveBeenCalledOnce();
      expect(history.pushState).toHaveBeenCalledTimes(1);
    } finally { await root.unmount(); }
  });

  it("puts the list beneath a conversation a phone opened from another People view", async () => {
    const history = historyWindow("/people?view=requests&request=one", true);
    const root = createTestRoot("People cross-view conversation");
    let current: ReturnType<typeof usePeopleRoute> | undefined;
    function Probe() { current = usePeopleRoute(); return null; }
    try {
      await root.render(<Probe />);
      await act(() => current![1]({ view: "inbox", contactId: "first" }));
      expect(history.path()).toBe("/people?contact=first");
      expect(history.entries).toEqual(["https://ship.example/people?view=requests&request=one", "https://ship.example/people"]);
      await act(() => current![2]());
      expect(history.back).toHaveBeenCalledOnce();
    } finally { await root.unmount(); }
  });

  it("puts the list beneath a conversation a phone reached directly", async () => {
    const history = historyWindow("/people?contact=first", true);
    const root = createTestRoot("People direct conversation");
    let current: ReturnType<typeof usePeopleRoute> | undefined;
    function Probe() { current = usePeopleRoute(); return null; }
    try {
      await root.render(<Probe />);
      expect(history.entries).toEqual(["https://ship.example/people"]);
      expect(history.path()).toBe("/people?contact=first");
      expect(current![0].contactId).toBe("first");
      await act(() => current![2]());
      expect(history.back).toHaveBeenCalledOnce();
      expect(history.pushState).toHaveBeenCalledTimes(1);
    } finally { await root.unmount(); }
  });

  it("replaces a directly reached conversation with its list on a wide screen, without adding history", async () => {
    const history = historyWindow("/people?contact=first", false);
    const root = createTestRoot("People wide back");
    let current: ReturnType<typeof usePeopleRoute> | undefined;
    function Probe() { current = usePeopleRoute(); return null; }
    try {
      await root.render(<Probe />);
      expect(history.pushState).not.toHaveBeenCalled();
      await act(() => current![2]());
      expect(history.back).not.toHaveBeenCalled();
      expect(history.pushState).not.toHaveBeenCalled();
      expect(history.path()).toBe("/people");
    } finally { await root.unmount(); }
  });

  it("puts the list beneath a directly reached conversation once the instrument narrows to one pane", async () => {
    const history = historyWindow("/people?contact=first", false);
    const root = createTestRoot("People narrowed");
    let current: ReturnType<typeof usePeopleRoute> | undefined;
    function Probe() { current = usePeopleRoute(); return null; }
    try {
      await root.render(<Probe />);
      expect(history.pushState).not.toHaveBeenCalled();
      await act(() => history.resize(700));
      expect(history.entries).toEqual(["https://ship.example/people"]);
      expect(history.path()).toBe("/people?contact=first");
      await act(() => history.resize(600));
      expect(history.pushState).toHaveBeenCalledTimes(1);
      await act(() => current![2]());
      expect(history.back).toHaveBeenCalledOnce();
    } finally { await root.unmount(); }
  });
});
