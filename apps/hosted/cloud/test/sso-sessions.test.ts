import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { json } from "../../server/testing/agent-sign-in.ts";
import { startAuthHost } from "../../server/testing/auth-host.ts";
import { openDesktopWindow } from "../../server/testing/desktop-sign-in.ts";
import { cloudSso } from "../src/implementation/sso.ts";
import declarations from "./sso-sessions.verifies.ts";

type AuthHost = Effect.Success<ReturnType<typeof startAuthHost>>;

const registration = (organizationId: string, name: string) => ({
  organizationId,
  providerId: `sso-${name}`,
  issuer: `https://${name}.example.com`,
  domain: `${name}.example.com`,
  oidcConfig: {
    clientId: "client",
    clientSecret: "secret",
    skipDiscovery: true,
    authorizationEndpoint: `https://${name}.example.com/authorize`,
    tokenEndpoint: `https://${name}.example.com/token`,
    jwksEndpoint: `https://${name}.example.com/jwks`,
  },
});

const managesItsOrganization = async (host: AuthHost) => {
  const { owner, team } = host;
  const created = await owner.send("POST", "/organization/create", {
    name: "Other",
    slug: "other",
    keepCurrentActiveOrganization: true,
  });
  const other = (await json(created))["id"] ?? "";
  const window = await openDesktopWindow(host, owner, team);
  const manage = async (person: typeof window, name: string) => {
    const providerId = `sso-${name}`;
    const responses = [
      await person.send("GET", `/sso/get-provider?providerId=${providerId}`),
      await person.send("POST", "/sso/update-provider", {
        providerId,
        domain: `new-${name}.example.com`,
      }),
      await person.send("POST", "/sso/request-domain-verification", { providerId }),
      await person.send("POST", "/sso/delete-provider", { providerId }),
    ];
    return responses.map((response) => response.status);
  };
  const stored = () => structuredClone(host.tables["ssoProvider"]);
  const register = async (person: typeof window, organization: string, name: string) => {
    const response = await person.send("POST", "/sso/register", registration(organization, name));
    return [response.status, await response.text()] as const;
  };

  expect((await register(window, other, "other"))[0]).toBe(403);
  expect(stored()).toEqual([]);
  expect(await register(owner, other, "other")).toEqual([200, expect.any(String)]);
  const before = stored();
  expect(await manage(window, "other")).toEqual([403, 403, 403, 403]);
  const verified = await window.send("POST", "/sso/verify-domain", { providerId: "sso-other" });
  expect(verified.status).toBe(403);
  expect(stored()).toEqual(before);

  expect(await register(window, team, "team")).toEqual([200, expect.any(String)]);
  expect(await manage(window, "team")).toEqual([200, 200, 201, 200]);
  expect(await manage(owner, "other")).toEqual([200, 200, 201, 200]);
  expect(stored()).toEqual([]);
};

tests(declarations, {
  "stay-in-their-organization": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("off", {
          plugins: [cloudSso({ removed: () => Promise.resolve(false) })],
          tables: ["ssoProvider"],
        });
        yield* Effect.promise(() => managesItsOrganization(host));
      }),
    { runs: 1 },
  ),
});
