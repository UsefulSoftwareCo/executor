import { withRequestLookups } from "@executor-js/apps-host/portable";
import type { McpBackend } from "@executor-js/mcp";
import { GrantId, type Grant } from "@executor-js/mcp-auth";
import { AppId } from "@executor-js/sdk/core";
import { Effect } from "effect";
import {
  formats,
  servedAppsDatabase,
  servedAppsHost,
} from "../../../../packages/apps-host/testing/served-apps.ts";
import { localMcpBackend } from "../src/implementation/mcp.ts";

const grantOf = (apps: ReadonlyArray<string> | "every app"): Grant => ({
  id: GrantId.make("grant_agent"),
  policy:
    apps === "every app"
      ? { kind: "all" }
      : {
          kind: "tools",
          approval: "client",
          apps: apps.map((app) => ({ app: AppId.make(app), tools: { kind: "all" } })),
        },
  target: { kind: "mcp", mode: "model" },
});

const localBackend = (apps: ReadonlyArray<string> | "every app") =>
  Effect.gen(function* () {
    const host = yield* servedAppsHost;
    for (const name of ["one", "two"])
      for (const format of formats)
        yield* host.save({ id: `app_${name}_${format}`, owner: "local", format });
    const backend: McpBackend<Error> = localMcpBackend(
      host.sql,
      host.executor,
      "grant_agent",
      Effect.succeed(grantOf(apps)),
    );
    const native = yield* Effect.fromNullishOr(backend.nativeApps);
    return { ...host, backend, native };
  });

export const localServedApps = (apps: ReadonlyArray<string> | "every app") =>
  Effect.gen(function* () {
    const { backend, native, askedDuring } = yield* localBackend(apps);
    const { value, asked } = yield* askedDuring(
      withRequestLookups(
        Effect.gen(function* () {
          yield* backend.listApps({ toolsOnly: true });
          yield* native.declared;
          yield* native.prompts;
          yield* native.resources;
          return yield* native.served;
        }),
      ),
    );
    return {
      served: value.map(({ app }) => app).toSorted(),
      asked: [...new Set(asked.flat())].toSorted(),
    };
  }).pipe(Effect.scoped, Effect.provide(servedAppsDatabase));

export const localListReads = (apps: ReadonlyArray<string> | "every app") =>
  Effect.gen(function* () {
    const { native, askedDuring } = yield* localBackend(apps);
    const lists: ReadonlyArray<Effect.Effect<unknown, Error>> = [
      native.declared,
      native.prompts,
      native.resources,
      native.resourceTemplates,
    ];
    return yield* Effect.forEach(lists, (list) =>
      Effect.map(askedDuring(withRequestLookups(list)), ({ asked, statements }) => ({
        asked,
        statements: statements.length,
      })),
    );
  }).pipe(Effect.scoped, Effect.provide(servedAppsDatabase));
