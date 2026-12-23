import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedTestHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./connection-shared-account.verifies.ts";

const source = (personal: "desk" | "desk.many()") => `
import { defineApp, defineProvider, header, object, query, router, secrets, string } from "apps";
const desk = defineProvider({
  name: "Desk",
  hosts: ["desk.invalid"],
  auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }), request: ({ token }) => [header("Authorization", token)] }) },
  health: async () => {},
});
const status = query({ input: object({}) }, async () => ({ ok: true }));
export default defineApp(
  { app: { accounts: { workspace: desk } }, user: { accounts: { service: ${personal} } } },
  async () => ({ tools: router({ status }) }),
);
`;

tests(declarations, {
  "personal-accounts-are-optional": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const release = yield* api.framework.release({ params: { organization } });
      const deploy = (name: string, personal: "desk" | "desk.many()") =>
        Effect.gen(function* () {
          const app = yield* api.appManagement.create({
            params: { organization },
            payload: {
              name,
              files: [
                { path: "index.ts", content: source(personal) },
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: name.toLowerCase(),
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
          return app.id;
        });
      const member = yield* (yield* host.member).http();
      const save = (id: string, app: string) =>
        member
          .execute(
            HttpClientRequest.bodyJsonUnsafe(
              HttpClientRequest.post(`/api/organizations/${organization}/mcp-connections`),
              {
                id: `${id}-${app}`,
                name: id,
                apps: [{ app, runsAs: [{ kind: "app" }], tools: { kind: "all" } }],
              },
            ),
          )
          .pipe(
            Effect.flatMap((response) =>
              Effect.map(response.text, (text) => ({ status: response.status, text })),
            ),
          );
      const needs = yield* save("needs", yield* deploy("Needs", "desk"));
      expect(needs.status, needs.text).toBe(400);
      expect(needs.text).toContain('"reason":"target"');
      const optional = yield* save("optional", yield* deploy("Optional", "desk.many()"));
      expect(optional.status, optional.text).toBe(200);
    }),
});
