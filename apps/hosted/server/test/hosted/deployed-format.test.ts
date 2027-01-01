import { expect } from "@effect/vitest";
import { answerWhen, hostedAppTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { AppId } from "@executor-js/sdk/contracts";
import { Effect, Schema } from "effect";
import declarations from "./deployed-format.verifies.ts";

const v1 = {
  name: "v1",
  summary: "This app's format is v1 (apps 0.0.1).",
};
const index = [
  `import { defineApp, object, string, query, router } from "apps";`,
  `const hello = query({ input: object({}), output: string() }, async () => "hello");`,
  `export default defineApp({}, { tools: router({ hello }) });`,
  "",
].join("\n");

const Apps = Schema.Array(
  Schema.Struct({
    id: AppId,
    activeVersion: Schema.NullOr(Schema.String),
    copiedFrom: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  }),
);
const isExecutorApp = ({ activeVersion, copiedFrom }: (typeof Apps.Type)[number]) =>
  copiedFrom?.name === "executor" && activeVersion !== null;
const Linked = Schema.Array(Schema.Struct({ account: Schema.Struct({ id: Schema.String }) }));

tests(declarations, {
  "a-deploy-names-its-format": () =>
    Effect.gen(function* () {
      const host = yield* hostedAppTestHost;
      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const release = yield* api.framework.release({ params: { organization } });
      const files = [
        { path: "index.ts", content: index },
        {
          path: "package.json",
          content: JSON.stringify({ type: "module", dependencies: { apps: release.version } }),
        },
      ] as const;
      const direct = yield* api.apps.deploy({
        params: { organization },
        payload: { name: "Greeter", files },
      });
      expect(direct.format).toEqual(v1);
      const saved = yield* api.appManagement.create({
        params: { organization },
        payload: { name: "Saved greeter", files },
      });
      expect(saved).not.toHaveProperty("format");
      const params = { organization, app: saved.id };
      const deployed = yield* api.appManagement.deploy({ params, payload: { files } });
      expect(deployed.app.format).toEqual(v1);
    }),
  "an-agents-deploy-names-its-format": () =>
    Effect.gen(function* () {
      const host = yield* hostedAppTestHost;
      const http = yield* host.http();
      const path = `/api/organizations/${host.organization.id}/apps`;
      const apps = yield* answerWhen(http, path, Apps, (all) => all.some(isExecutorApp));
      const executorApp = yield* Effect.fromNullishOr(apps.find(isExecutorApp));
      yield* answerWhen(
        http,
        `${path}/${executorApp.id}/accounts/user`,
        Linked,
        (all) => all.length > 0,
      );
      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const release = yield* api.framework.release({ params: { organization } });
      const files = [
        { path: "index.ts", content: index },
        {
          path: "package.json",
          content: JSON.stringify({ type: "module", dependencies: { apps: release.version } }),
        },
      ];
      const deployThrough = (slug: string, name: string) =>
        Effect.gen(function* () {
          const mcp = yield* host.mcp;
          return yield* mcp.callTool("call", {
            calls: {
              path: `tools.${slug}.apps.deploy`,
              input: { body: { name, files } },
            },
          });
        });
      const named = {
        structuredContent: {
          execution: { ok: true, toolCalls: [{ outcome: "success", deployedFormat: v1.summary }] },
        },
      };
      expect(yield* deployThrough("executor", "Called greeter")).toMatchObject(named);
      const renamed = yield* api.apps.rename({
        params: { organization, app: executorApp.id },
        payload: { name: "Manager" },
      });
      expect(yield* deployThrough(renamed.slug, "Later greeter")).toMatchObject(named);
    }),
});
