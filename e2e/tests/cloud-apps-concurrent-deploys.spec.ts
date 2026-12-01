import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { cpuBurnApp } from "../support/cpu-burn-app.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { readAppDirectory } from "../support/app-source.ts";

import {
  builtInPageFiles,
  expectBuiltInPage,
  servedBuiltInPage,
} from "../support/built-in-page-app.ts";
import { driver } from "../support/platform.ts";
const kinds = ["page", "page", "no page", "no page", "openapi"] as const;

const openapiSource = `import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import { Layer } from "effect";
import { McpProtocol } from "effect/ai";

export const Items = OpenApi.tools({
  prefix: "items",
  description: "Items in a small catalogue.",
  source: {
    document: {
      openapi: "3.1.0",
      info: { title: "Items", version: "1.0.0" },
      servers: [{ url: "https://items.example.com" }],
      paths: {
        "/items": { get: { operationId: "ListItems", responses: { "200": { description: "The items" } } } },
        "/items/{id}": {
          get: {
            operationId: "GetItem",
            parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
            responses: { "200": { description: "One item" } },
          },
        },
      },
    },
  },
  allowedOrigin: "https://items.example.com",
});

export const app = Items.pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "items",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`;

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String });
const Addressed = Schema.Struct({
  address: Schema.Struct({ url: Schema.String }),
  warnings: Schema.optional(Schema.Array(Schema.Unknown)),
});

layer(HostedLive, { excludeTestServices: true })("Cloud concurrent deploys", (it) => {
  it.effect(
    scenarios.cloudAppsConcurrentDeploys.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            evidence = yield* Evidence;
          const { agent } = yield* selfHostAppsHostSetup;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
            (file) => file.path === "package.json",
          );
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const withPage = builtInPageFiles(manifest);
          const withOpenapi = [manifest, { path: "index.ts", content: openapiSource }];
          const deploys = yield* Effect.all(
            kinds.map((kind, index) =>
              Effect.gen(function* () {
                const started = Date.now();
                const answer = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
                  name: `Concurrent ${index + 1} ${randomUUID().slice(0, 6)}`,
                  files: kind === "page" ? withPage : kind === "openapi" ? withOpenapi : cpuBurnApp,
                });
                return {
                  index,
                  kind,
                  ms: Date.now() - started,
                  status: answer.status,
                  body: answer.body,
                };
              }),
            ),
            { concurrency: "unbounded" },
          );
          for (const deploy of deploys) {
            const id = (deploy.body as { readonly id?: string }).id;
            if (deploy.status === 200 && id !== undefined)
              yield* Effect.addFinalizer(() =>
                api.request(actors.owner, "DELETE", `${prefix}/apps/${id}`).pipe(Effect.ignore),
              );
          }
          yield* evidence.json("concurrent-deploys.json", deploys);
          expect(
            deploys
              .filter((deploy) => deploy.status !== 200)
              .map((deploy) => ({ index: deploy.index, status: deploy.status, body: deploy.body })),
            "five new-format deploys sent at once, two with a page Executor builds, two with no page and one importing apps/openapi, all succeed",
          ).toEqual([]);
          const owner = yield* agent(actors.owner, "concurrent-deploys");
          for (const deploy of deploys.filter((each) => each.kind === "no page")) {
            const app = yield* body(Deployed, { status: deploy.status, body: deploy.body });
            const answered = yield* owner.raw(`Call concurrent app ${deploy.index + 1}`, "call", {
              calls: { path: `tools[${JSON.stringify(app.slug)}].copy`, input: {} },
            });
            expect(
              JSON.stringify(answered.structuredContent),
              `the app deployed as number ${deploy.index + 1} answers its tool`,
            ).toContain('"ok":true');
          }
          for (const deploy of deploys.filter((each) => each.kind === "page")) {
            const answer = yield* body(Addressed, { status: deploy.status, body: deploy.body });
            expect(
              answer.warnings ?? [],
              `the app deployed as number ${deploy.index + 1} has its page built, with nothing to warn of`,
            ).toEqual([]);
            const served = yield* servedBuiltInPage((path) =>
              driver(`GET ${path} of app ${deploy.index + 1}`, () =>
                fetch(new URL(path, answer.address.url), {
                  headers: { accept: "text/html", "sec-fetch-mode": "navigate" },
                  redirect: "manual",
                }).then((response) => response.text()),
              ).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 10 })),
            );
            expectBuiltInPage(served);
          }
          for (const deploy of deploys.filter((each) => each.kind === "openapi")) {
            const app = yield* body(Deployed, { status: deploy.status, body: deploy.body });
            const searched = yield* owner.raw(
              `Search concurrent app ${deploy.index + 1}`,
              "search",
              {
                namespace: app.slug,
                query: "",
                limit: 10,
              },
            );
            const paths = (
              searched.structuredContent as {
                readonly items?: ReadonlyArray<{ readonly path?: string }>;
              }
            ).items?.map((item) => item.path);
            expect(
              paths?.toSorted(),
              `the app deployed as number ${deploy.index + 1} lists its OpenAPI tools`,
            ).toEqual(
              ["items.GetItem", "items.ListItems"]
                .map((name) => `tools[${JSON.stringify(app.slug)}].${name}`)
                .toSorted(),
            );
          }
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});
