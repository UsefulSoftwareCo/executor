import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedAppTestHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./browser-profile.verifies.ts";

const source = `
import { array, defineApp, defineProvider, header, object, query, router, secrets, string } from "apps";
import { managedBrowserSession } from "apps/browser";
const site = managedBrowserSession({ url: "https://example.com/" });
const desk = defineProvider({
  name: "Desk",
  hosts: ["desk.invalid"],
  auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }), request: ({ token }) => [header("Authorization", token)] }) },
});
const profiles = query({ input: object({}), output: array(string()) }, async (ctx) => ctx.app.accounts.browser.map(({ id }) => id));
export default defineApp(
  { app: { accounts: { browser: site.provider.many(), desks: desk.many() } } },
  { tools: router({ profiles }) },
);
`;

tests(declarations, {
  "editors-create-empty-profiles": () =>
    Effect.gen(function* () {
      const host = yield* hostedAppTestHost;
      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const release = yield* api.framework.release({ params: { organization } });
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "Site",
          files: [
            { path: "index.ts", content: source },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "site",
                type: "module",
                dependencies: { apps: release.version },
              }),
            },
          ],
        },
      });
      const params = { organization, app: app.id };
      const { revision } = yield* api.appManagement.source({ params });
      yield* api.appManagement.deploy({ params, payload: { commit: revision.commit } });
      const { revision: access } = yield* api.resourceAccess.app({ params });
      yield* api.resourceAccess.shareApp({
        params,
        payload: { audience: { kind: "everyone" }, revision: access },
      });

      const profile = yield* api.appAccounts.appBrowserProfile({
        params: { ...params, requirement: "browser" },
        payload: { label: "Public" },
      });
      expect(profile.label).toBe("Public");
      const refusal = (requirement: string) =>
        api.appAccounts
          .appBrowserProfile({ params: { ...params, requirement }, payload: {} })
          .pipe(Effect.flip);
      expect(yield* refusal("desks")).toMatchObject({
        _tag: "RequirementMismatch",
        reason: "browser",
      });
      expect(yield* refusal("missing")).toMatchObject({
        _tag: "RequirementMismatch",
        reason: "requirement",
      });

      const joined = yield* host.member;
      const member = yield* joined.api(HostedApi);
      const denied = yield* member.appAccounts
        .appBrowserProfile({ params: { ...params, requirement: "browser" }, payload: {} })
        .pipe(Effect.flip);
      expect(denied).toMatchObject({ _tag: "OrganizationForbidden" });

      const links = yield* api.appAccounts.appList({ params });
      expect(links.map(({ requirement, account }) => [requirement, account.id])).toEqual([
        ["browser", profile.id],
      ]);
    }),
});
