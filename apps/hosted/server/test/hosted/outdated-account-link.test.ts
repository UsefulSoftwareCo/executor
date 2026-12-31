import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedAppTestHost, tests } from "@executor-js/lab";
import { ToolName } from "@executor-js/sdk/contracts";
import { Effect, Exit, Redacted } from "effect";
import declarations from "./outdated-account-link.verifies.ts";

const source = (provider: string) => `
import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";
const desk = defineProvider({
  name: "${provider}",
  auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }) }) },
});
const accounts = query({ input: object({}) }, async (ctx) => ({
  app: ctx.app.accounts.team.map(({ id }) => id),
  user: (ctx.user?.accounts.own ?? []).map(({ id }) => id),
}));
export default defineApp(
  { app: { accounts: { team: desk.many() } }, user: { accounts: { own: desk.many() } } },
  { tools: router({ accounts }) },
);
`;

tests(declarations, {
  "calls-skip-outdated-accounts": () =>
    Effect.gen(function* () {
      const host = yield* hostedAppTestHost;
      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const release = yield* api.framework.release({ params: { organization } });
      const files = (provider: string) =>
        [
          { path: "index.ts", content: source(provider) },
          {
            path: "package.json",
            content: JSON.stringify({
              name: "desk",
              type: "module",
              dependencies: { apps: release.version },
            }),
          },
        ] as const;
      const { id: app } = yield* api.appManagement.create({
        params: { organization },
        payload: { name: "Desk", files: files("Desk") },
      });
      const params = { organization, app };
      yield* api.appManagement.deploy({ params, payload: { files: files("Desk") } });
      const { revision: access } = yield* api.resourceAccess.app({ params });
      yield* api.resourceAccess.shareApp({
        params,
        payload: { audience: { kind: "everyone" }, revision: access },
      });
      const memberApi = yield* (yield* host.member).api(HostedApi);
      const submit = (
        client: typeof api,
        connection: Parameters<typeof api.accounts.submit>[0]["params"]["connection"],
      ) =>
        client.accounts.submit({
          params: { organization, connection },
          payload: { method: "token", fields: Redacted.make({ token: "desk-token" }) },
        });
      const connect = Effect.gen(function* () {
        const team = yield* api.appAccounts.appConnect({
          params: { ...params, requirement: "team" },
          payload: {},
        });
        const own = yield* memberApi.appAccounts.userConnect({
          params: { ...params, requirement: "own" },
          payload: {},
        });
        return {
          team: (yield* submit(api, team.id)).id,
          own: (yield* submit(memberApi, own.id)).id,
        };
      });
      const call = memberApi.tools.call({
        params,
        payload: { tool: ToolName.make("accounts"), input: {} },
      });

      const outdated = yield* connect;
      yield* api.appManagement.deploy({ params, payload: { files: files("Desk v2") } });
      expect(yield* Effect.flip(call)).toMatchObject({
        _tag: "AccountSelectionInvalid",
        reason: "provider_mismatch",
      });

      const current = yield* connect;
      const used = { app: [current.team], user: [current.own] };
      expect(yield* Effect.exit(call)).toEqual(Exit.succeed(used));
      yield* api.appAccounts.appUnlink({
        params: { ...params, requirement: "team", account: outdated.team },
      });
      yield* memberApi.appAccounts.userUnlink({
        params: { ...params, requirement: "own", account: outdated.own },
      });
      expect(yield* call).toEqual(used);
    }),
});
