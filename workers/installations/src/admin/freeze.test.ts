import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { AccountStore } from "../store";
import { InstallationOnboardingStore } from "../onboarding";
import { CloudflareInstallationAdminAccess } from "./access";
import { InstallationAdminHttp } from "./http";
import { ShipInsight } from "./insight";
import { InstallationAdminService } from "./service";

const origin = "http://localhost:8976";

function stack() {
  const accounts = new AccountStore(env.INSTALLATIONS_DB, "example.com");
  const onboarding = new InstallationOnboardingStore(env.INSTALLATIONS_DB, accounts);
  const service = new InstallationAdminService(env.INSTALLATIONS_DB, accounts, onboarding,
    { id: "principal_freeze_operator", email: "operator@gsv.invalid", displayName: "Operator" }, {});
  const insight = new ShipInsight(env.INSTALLATIONS_DB);
  const http = new InstallationAdminHttp(service, new CloudflareInstallationAdminAccess({ environment: "development", origin }),
    origin, {}, undefined, insight);
  return { accounts, http, insight };
}

function form(values: Record<string, string>): Request {
  return new Request(`${origin}/admin/freeze`, { method: "POST", headers: { origin }, body: new URLSearchParams(values) });
}

function api(body?: Record<string, string | boolean>, requestOrigin = origin): Request {
  return body === undefined
    ? new Request(`${origin}/admin/api/freeze`)
    : new Request(`${origin}/admin/api/freeze`, {
      method: "POST", headers: { origin: requestOrigin, "content-type": "application/json" }, body: JSON.stringify(body),
    });
}

it("freezes and thaws every Ship from the confirmed form, auditing each switch", async () => {
  const { accounts, http, insight } = stack();
  const page = await http.handle(new Request(`${origin}/admin/freeze`));
  expect(page?.status).toBe(200);
  expect(page?.headers.get("cache-control")).toBe("no-store");
  expect(await page!.text()).toContain("Freeze every Ship");

  const unconfirmed = await http.handle(form({ action: "freeze", confirm: "yes" }));
  expect(unconfirmed?.status).toBe(400);
  expect(await unconfirmed!.text()).toContain("Type freeze to confirm");
  expect(await accounts.deploymentFrozen()).toBe(false);

  const frozen = await http.handle(form({ action: "freeze", confirm: "freeze", reason: "move rehearsal" }));
  expect(frozen?.status).toBe(303);
  expect(frozen?.headers.get("location")).toBe("/admin/freeze");
  expect(await accounts.deploymentFrozen()).toBe(true);
  expect(await (await http.handle(new Request(`${origin}/admin/freeze`)))!.text()).toContain("Thaw every Ship");

  expect((await http.handle(form({ action: "thaw", confirm: "thaw" })))?.status).toBe(303);
  expect(await accounts.deploymentFrozen()).toBe(false);
  expect((await insight.audit.list({ page: 1 })).events.slice(0, 2)).toMatchObject([
    { action: "deployment.thaw", outcome: "completed" },
    { action: "deployment.freeze", outcome: "completed", reason: "move rehearsal" },
  ]);
});

it("reads and switches the freeze through the JSON API, only from the operator origin", async () => {
  const { accounts, http } = stack();
  expect(await (await http.handle(api()))!.json()).toEqual({ frozen: false, frozenAt: null });
  expect((await http.handle(api({ frozen: true }, "https://elsewhere.example")))?.status).toBe(403);
  expect((await http.handle(api({ frozen: "yes" })))?.status).toBe(400);
  expect(await accounts.deploymentFrozen()).toBe(false);

  const frozen = await http.handle(api({ frozen: true, reason: "move" }));
  expect(frozen?.status).toBe(200);
  expect(await frozen!.json()).toMatchObject({ frozen: true, frozenAt: expect.any(Number) });
  expect(await (await http.handle(api({ frozen: false })))!.json()).toEqual({ frozen: false, frozenAt: null });
  expect(await accounts.deploymentFrozen()).toBe(false);
});
