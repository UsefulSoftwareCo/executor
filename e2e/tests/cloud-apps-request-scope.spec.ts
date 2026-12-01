import { expect, layer } from "@effect/vitest";
import { Duration, Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body, type Session } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });

const settingsApp = (label: string, timeZone: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: `scope-${label}`,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Settings } from "apps"
import { Config, Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

export const settings = Settings.declare({
  TIME_ZONE: Settings.text("Time zone", { default: ${JSON.stringify(timeZone)} })
})

const ReadTool = Tool.make("own_time_zone", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(ReadTool)

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ own_time_zone: () => Config.String("TIME_ZONE").pipe(Effect.orDie) })),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "scope-${label}",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const bounded = Duration.seconds(20);

layer(HostedLive, { excludeTestServices: true })(
  "Cloud's new-format routes, request by request",
  (it) => {
    it.effect(scenarios.cloudAppsRequestsOwnTheirs.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const other = yield* body(
            Schema.Struct({ id: Schema.String }),
            yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
              name: `Scope ${suffix}`,
              slug: `scope-${suffix}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
          );
          const side = (label: "A" | "B", actor: Session, organization: string, timeZone: string) =>
            Effect.gen(function* () {
              const prefix = `/api/organizations/${organization}`;
              const deployed = yield* api.request(actor, "POST", `${prefix}/apps/deploy`, {
                name: `Scope ${label} ${suffix}`,
                files: settingsApp(label.toLowerCase(), timeZone),
              });
              expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
              const app = yield* body(Deployed, deployed);
              yield* Effect.addFinalizer(() =>
                Effect.ignore(api.request(actor, "DELETE", `${prefix}/apps/${app.id}`)),
              );
              const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
                name: `Scope ${label} ${suffix}`,
              });
              const key = yield* body(Token, issued);
              yield* Effect.addFinalizer(() =>
                Effect.ignore(
                  api.request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id }),
                ),
              );
              const client = yield* mcp.connect(key.key, `scope-${label}`, {
                organization,
                mode: "model",
              });
              return { label, actor, organization, prefix, app, timeZone, client };
            });
          const a = yield* side("A", actors.owner, actors.organization.id, "Europe/Paris");
          const b = yield* side("B", actors.member, other.id, "Asia/Tokyo");
          const answers: Array<{
            round: number;
            side: string;
            route: string;
            status: number;
            ms: number;
            body: string;
          }> = [];
          const ask = (
            round: number,
            own: typeof a,
            foreign: typeof a,
            route: string,
            request: Effect.Effect<
              { readonly status: number; readonly body: unknown },
              unknown,
              never
            >,
          ) =>
            Effect.gen(function* () {
              const started = Date.now();
              const answer = yield* request.pipe(
                Effect.timeoutOrElse({
                  duration: bounded,
                  orElse: () =>
                    Effect.die(
                      new Error(
                        `${own.label}'s ${route} did not answer within 20 s in round ${round}`,
                      ),
                    ),
                }),
              );
              const text = JSON.stringify(answer.body) ?? "";
              answers.push({
                round,
                side: own.label,
                route,
                status: answer.status,
                ms: Date.now() - started,
                body: text.slice(0, 300),
              });
              expect(
                answer.status,
                `${own.label} ${route} round ${round}: ${text.slice(0, 300)}`,
              ).toBeLessThan(500);
              expect(text, `${own.label} ${route} round ${round}`).not.toContain(foreign.app.id);
              expect(text, `${own.label} ${route} round ${round}`).not.toContain(foreign.timeZone);
              return text;
            });
          for (let round = 1; round <= 3; round++)
            for (const [own, foreign] of [
              [a, b],
              [b, a],
            ] as const) {
              const settings = yield* ask(
                round,
                own,
                foreign,
                "dashboard settings",
                api.request(
                  own.actor,
                  "GET",
                  `/dashboard/api/apps-host/apps/${own.app.id}/settings`,
                ),
              );
              expect(settings, `${own.label} sees its own setting default`).toContain(own.timeZone);
              yield* ask(
                round,
                own,
                foreign,
                "runs",
                api.request(own.actor, "GET", `${own.prefix}/apps/${own.app.id}/runs`),
              );
              yield* ask(
                round,
                own,
                foreign,
                "/ui",
                api.request(own.actor, "GET", `${own.prefix}/apps/${own.app.id}/ui`),
              );
              const called = yield* ask(
                round,
                own,
                foreign,
                "gateway call",
                own.client
                  .use(`${own.label}: own time zone, round ${round}`, (client, signal) =>
                    client.callTool(
                      {
                        name: "call",
                        arguments: {
                          calls: {
                            path: `tools[${JSON.stringify(own.app.slug)}].own_time_zone`,
                            input: {},
                          },
                        },
                      },
                      undefined,
                      { signal },
                    ),
                  )
                  .pipe(Effect.map((result) => ({ status: 200, body: result }))),
              );
              expect(called, `${own.label}'s app answers with its own setting`).toContain(
                own.timeZone,
              );
            }
          yield* evidence.json("requests-own-theirs", answers);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    );
  },
);
