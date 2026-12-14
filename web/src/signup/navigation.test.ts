import { describe, expect, it } from "vitest";
import { presumedSpaceDomain, signupDestination, signupHomepage, signupMessenger } from "./navigation";

describe("browser signup handoff", () => {
  it("links signup home to the operator domain", () => {
    expect(signupHomepage("https://accounts.example.com")).toBe("https://example.com/");
    expect(signupHomepage("http://localhost:1507")).toBeUndefined();
  });
  it("carries the inviter's profile alongside setup authorization without query credentials", () => {
    const profile = "https://esteve.ship.space/profile";
    const destination = new URL(signupDestination("https://new.ship.space", `onboard_${"x".repeat(43)}`, { invite: profile }));
    const fragment = new URLSearchParams(destination.hash.slice(1));
    expect(destination.pathname).toBe("/onboarding");
    expect(destination.search).toBe("?signup=1");
    expect(fragment.get("invite")).toBe(profile);
    expect(fragment.get("onboarding")).toBe(`onboard_${"x".repeat(43)}`);
  });
  it("opens a request to the inviter on an existing Ship, as their profile page does", () => {
    const destination = new URL(signupDestination("https://ada.ship.space", null, { invite: "https://esteve.ship.space/profile" }));
    expect(destination.pathname).toBe("/people");
    expect(destination.searchParams.get("compose")).toBe("https://esteve.ship.space/profile");
    expect(destination.hash).toBe("");
  });
  it("carries setup authority only in the existing onboarding fragment", () => {
    const token = `onboard_${"x".repeat(43)}`;
    const destination = new URL(signupDestination("https://new.gsv.space", token));
    expect(destination.pathname).toBe("/onboarding");
    expect(destination.search).toBe("?signup=1");
    expect(destination.hash).toBe(`#${token}`);
    expect(signupDestination("https://new.gsv.space", null)).toBe("https://new.gsv.space/");
  });

  it("carries the messenger a signup came from, so the new Ship opens its connection", () => {
    const token = `onboard_${"x".repeat(43)}`;
    const destination = new URL(signupDestination("https://new.gsv.space", token, { messenger: signupMessenger("whatsapp") }));
    const fragment = new URLSearchParams(destination.hash.slice(1));
    expect(destination.search).toBe("?signup=1");
    expect(fragment.get("onboarding")).toBe(token);
    expect(fragment.get("messenger")).toBe("whatsapp");
    expect(signupMessenger("telegram")).toBe("telegram");
    expect(signupMessenger("imessage")).toBe("imessage");
    // Any other source is a campaign, not a messenger.
    expect(signupMessenger("facebook")).toBeNull();
    expect(signupMessenger(undefined)).toBeNull();
    expect(new URL(signupDestination("https://new.gsv.space", token, { messenger: signupMessenger("facebook") })).hash).toBe(`#${token}`);
  });

  it.each([["accounts.ship.space", "ship.space"], ["signup.gsv.space", "gsv.space"], ["ship.space", undefined], ["localhost", undefined], ["accounts.localhost", undefined]])("presumes the space domain under %s as %s", (hostname, domain) => {
    expect(presumedSpaceDomain(hostname)).toBe(domain);
  });

  it("supports a local Space during the complete signup flow", () => {
    expect(new URL(signupDestination("http://friend.localhost:8978", `onboard_${"x".repeat(43)}`)).origin)
      .toBe("http://friend.localhost:8978");
  });

  it.each(["javascript:alert(1)", "https://user:secret@gsv.space", "https://gsv.space/path", "https://gsv.space#token", "http://space.example", "http://localhost.example", "http://notlocalhost"])("rejects an invalid destination %s", (origin) => {
    expect(() => signupDestination(origin)).toThrow();
  });
});
