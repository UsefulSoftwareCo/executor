import {
  appsHostDashboard,
  viewAsExecutor,
  withRequestLookups,
} from "@executor-js/apps-host/portable";
import type { McpBackend } from "@executor-js/mcp";
import { GrantId, type Grant } from "@executor-js/mcp-auth";
import { AppId, AppSkillName } from "@executor-js/sdk/core";
import { Effect } from "effect";
import {
  formats,
  servedAppsDatabase,
  servedAppsHost,
} from "../../../../packages/apps-host/testing/served-apps.ts";
import { AppsHostPlane } from "../../../../packages/apps-host/src/node/executor.ts";
import { localMcpBackend } from "../src/implementation/mcp.ts";
import { withShownReads } from "../src/implementation/shown-reads.ts";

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

const keptVersions = {
  read: (_app: string, version: string) =>
    Effect.succeedSome({
      id: version,
      owner: "local",
      build: "bld_any",
      sourceCommit: null,
      createdAt: 0,
      files: [{ path: "index.ts", content: "" }],
    }),
};

export const localShownReads = Effect.gen(function* () {
  const host = yield* localBackend("every app");
  const executor = {
    ...host.executor,
    [AppsHostPlane]: { ...host.executor[AppsHostPlane], pages: { versions: keptVersions } },
  } as unknown as typeof host.executor;
  const view = appsHostDashboard(executor, {
    caller: Effect.die("Reading an app asks for no caller"),
  }).view(executor);
  const read = withShownReads(executor, viewAsExecutor(view));
  const outcome = <A, E extends { readonly _tag: string }, R>(asked: Effect.Effect<A, E, R>) =>
    Effect.match(asked, { onFailure: ({ _tag }) => _tag, onSuccess: () => "answered" });
  const outcomes = (app: AppId) =>
    Effect.all({
      version: outcome(read.apps.version({ app })),
      tools: outcome(read.tools.list({ app })),
      index: outcome(read.tools.index({ app })),
      skills: outcome(read.skills.list({ app })),
      bundle: outcome(read.skills.bundle({ app })),
      schedules: outcome(read.schedules.definitions({ app })),
      webhooks: outcome(read.webhooks.definitions({ app })),
      workflows: outcome(read.apps.workflows.list({ app })),
    });
  const app = AppId.make("app_one_new");
  const stored = [{ name: "guide", description: "A guide.", files: { "SKILL.md": "Follow it." } }];
  yield* host.sql`update apps_host_deployments set skills = ${JSON.stringify(stored)}::jsonb where app = ${app}`;
  const guide = yield* Effect.gen(function* () {
    const { content } = yield* read.skills.read({ app, name: AppSkillName.make("guide") });
    const span = yield* Effect.currentSpan;
    return { content, operation: span.attributes.get("executor.skill.operation") };
  }).pipe(Effect.withSpan("reading a skill"));
  return {
    guide,
    running: yield* outcomes(app),
    undeployed: yield* outcomes(AppId.make("app_one_undeployed")),
    unread: yield* host.whileTheHostCannotRead(outcomes(app)),
    unchanged:
      read.tools.call === executor.tools.call &&
      read.tools.resume === executor.tools.resume &&
      read.apps.deploy === executor.apps.deploy,
  };
}).pipe(Effect.scoped, Effect.provide(servedAppsDatabase));
