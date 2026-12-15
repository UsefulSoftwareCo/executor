import { Effect, Option } from "effect";
import type { McpBackend } from "@executor-js/mcp";
import {
  AppId,
  ToolNotFound,
  VersionId,
  VersionNotFound,
  type Executor,
  type Tool,
  type AppAddress,
} from "@executor-js/sdk/core";
import type { KeptVersion } from "./version-store.ts";
import type { CallerIdentity } from "../../../apps-next/src/contract.ts";
import {
  AppsHostPlane,
  appsHostAddress,
  appsHostAppView,
  type AppView,
  appsHostPlane,
  type WithAppsHost,
} from "./executor.ts";
import { appsHostBackend, newFormatApproval } from "./gateway.ts";
import type { ActiveDeployment } from "./storage.ts";
import { withRequestLookupsUnlessScoped } from "./request-deployments.ts";

export interface AppSetup {
  readonly app: AppId;
  readonly message: string;
  readonly settings: ReadonlyArray<string>;
}

export interface AppFacts {
  readonly format: "next";
  readonly address: AppAddress;
  readonly deployedAt: Date;
  readonly needsSetup: AppSetup | null;
  readonly databaseFull: {
    readonly bytes: number;
    readonly limit: number;
    readonly at: Date;
    readonly message: string;
  } | null;
}

const setupOf = (deployment: ActiveDeployment): AppSetup | null =>
  deployment.needs_setup === null
    ? null
    : {
        app: AppId.make(deployment.app),
        message: deployment.needs_setup.message,
        settings: deployment.needs_setup.settings,
      };

type DashboardBackend = Pick<
  McpBackend<Error>,
  | "listApps"
  | "listAccounts"
  | "listTools"
  | "searchableTools"
  | "callTool"
  | "listSkills"
  | "bundleSkills"
  | "readSkill"
  | "resumeInvocation"
>;

const executorBackend = (executor: Executor) =>
  ({
    listApps: (input) => executor.apps.list(input),
    listAccounts: () => Effect.succeed({}),
    listTools: (input, options) => executor.tools.list(input, options),
    searchableTools: (input, options) => executor.tools.searchable(input, options),
    callTool: (input, options) => executor.tools.call(input, options),
    listSkills: (input, options) => executor.skills.list(input, options),
    bundleSkills: (input, options) => executor.skills.bundle(input, options),
    readSkill: (input) => executor.skills.read(input),
    resumeInvocation: (request, response, options) =>
      executor.tools.resume({ requestId: request.requestId, response }, options),
  }) satisfies DashboardBackend as DashboardBackend as McpBackend<Error>;

const freshLookupsPerCall = <B extends object>(backend: B): B =>
  Object.fromEntries(
    Object.entries(backend).map(([name, method]) => [
      name,
      typeof method === "function"
        ? (...args: ReadonlyArray<unknown>) => {
            const result = (method as (...args: ReadonlyArray<unknown>) => unknown)(...args);
            return Effect.isEffect(result) ? withRequestLookupsUnlessScoped(result) : result;
          }
        : method,
    ]),
  ) as B;

const summaryOf = ({ inputSchema: _input, outputSchema: _output, ...summary }: Tool) => summary;

export const appsHostDashboard = (
  host: Executor,
  options: { readonly caller: Effect.Effect<CallerIdentity> },
) => {
  const plane = appsHostPlane(host);
  if (plane === undefined)
    throw new Error(
      "The dashboard view was given an Executor without the app host: wrap it with withAppsHost first.",
    );
  const active = (app: string) =>
    plane.active(app).pipe(Effect.orElseSucceed((): ActiveDeployment | undefined => undefined));
  const activeAll = plane.activeAll.pipe(
    Effect.orElseSucceed((): ReadonlyArray<ActiveDeployment> => []),
  );

  const address = appsHostAddress(host);
  const addressOf = (app: AppId): Effect.Effect<AppAddress> =>
    address === undefined
      ? Effect.die(new Error("The dashboard view was given an app host with no address."))
      : host.apps.get({ app }).pipe(Effect.orDie, Effect.flatMap(address));
  const isNew = (app: string) => Effect.map(active(app), (deployment) => deployment !== undefined);
  const tagOf = (error: unknown) => (error as { readonly _tag?: unknown } | null)?._tag;
  const notToday = (error: unknown) =>
    tagOf(error) === "AppNotDeployed" || tagOf(error) === "VersionNotFound";
  const todayFirst = <A, E, B, E2>(
    app: string,
    today: Effect.Effect<A, E>,
    newFormat: () => Effect.Effect<B, E2>,
  ): Effect.Effect<A | B, E | E2> =>
    today.pipe(
      Effect.catch((error: E): Effect.Effect<A | B, E | E2> =>
        notToday(error)
          ? Effect.flatMap(isNew(app), (yes): Effect.Effect<A | B, E | E2> =>
              yes ? newFormat() : Effect.fail(error),
            )
          : Effect.fail(error),
      ),
    );

  const answerFor =
    <A>(empty: A) =>
    <
      F extends (
        input: { readonly app: AppId },
        ...rest: never[]
      ) => Effect.Effect<unknown, unknown>,
    >(
      today: F,
    ): F =>
      ((input: { readonly app: AppId }, ...rest: never[]) =>
        todayFirst(input.app, today(input, ...rest), () => Effect.succeed(empty))) as unknown as F;
  const none = answerFor([]);
  const emptyPage = answerFor({ items: [] });

  const kept = plane.pages?.versions;
  const metadataOf = (code: string, version: KeptVersion) => ({
    id: VersionId.make(version.id),
    code,
    owner: version.owner,
    sourceCommit: version.sourceCommit,
    build: version.build,
    createdAt: new Date(version.createdAt),
  });
  const keptVersion = (executor: Executor, app: AppId, requested: VersionId | undefined) =>
    Effect.gen(function* () {
      const found = yield* executor.apps.get({ app });
      const deployment = yield* active(app);
      const wanted = requested ?? (deployment === undefined ? undefined : deployment.id);
      const version =
        wanted === undefined || kept === undefined
          ? Option.none<KeptVersion>()
          : yield* kept
              .read(app, wanted)
              .pipe(Effect.orElseSucceed(() => Option.none<KeptVersion>()));
      if (Option.isNone(version))
        return yield* new VersionNotFound({ app, version: VersionId.make(wanted ?? "none") });
      return { app: found, version: version.value };
    });

  const view = (executor: Executor): AppView => {
    const shown = appsHostAppView({ ...executor, [AppsHostPlane]: plane } as WithAppsHost);
    const gateway = freshLookupsPerCall(
      appsHostBackend(executor, executorBackend(executor), {
        restrict: (backend) => backend,
        caller: options.caller,
      }),
    );
    return {
      ...executor,
      tools: {
        ...executor.tools,
        list: gateway.listTools as Executor["tools"]["list"],
        call: gateway.callTool as Executor["tools"]["call"],
        approval: ((input: Parameters<Executor["tools"]["approval"]>[0]) =>
          Effect.flatMap(newFormatApproval(host, input.requestId), (found) =>
            found === undefined ? executor.tools.approval(input) : Effect.succeed(found),
          )) as Executor["tools"]["approval"],
        resume: ((
          input: Parameters<Executor["tools"]["resume"]>[0],
          resumeOptions?: Parameters<Executor["tools"]["resume"]>[1],
        ) =>
          Effect.flatMap(newFormatApproval(host, input.requestId), (found) =>
            found === undefined
              ? executor.tools.resume(input, resumeOptions)
              : gateway.resumeInvocation(
                  {
                    status: "approval-required",
                    requestId: input.requestId,
                    invocation: found.invocation,
                    elicitation: {
                      mode: "form",
                      message: "",
                      requestedSchema: { type: "object", properties: {} },
                    },
                    expiresAt: found.expiresAt,
                  },
                  input.response,
                  resumeOptions,
                ),
          )) as Executor["tools"]["resume"],
        index: ((input: Parameters<Executor["tools"]["index"]>[0]) =>
          todayFirst(input.app, executor.tools.index(input), () =>
            Effect.map(gateway.listTools({ app: input.app }), (page) => ({
              version: page.version,
              accounts: page.accounts,
              items: page.items.map(summaryOf),
              routers: page.routers,
            })),
          )) as Executor["tools"]["index"],
        get: ((input: Parameters<Executor["tools"]["get"]>[0]) =>
          todayFirst(input.app, executor.tools.get(input), () =>
            Effect.flatMap(gateway.listTools({ app: input.app }), (page) => {
              const found = page.items.find((tool) => tool.name === input.tool);
              return found === undefined
                ? Effect.fail(
                    new ToolNotFound({
                      app: input.app,
                      version: page.version,
                      tool: input.tool,
                    }),
                  )
                : Effect.succeed(found);
            }),
          )) as Executor["tools"]["get"],
      },
      skills: {
        ...executor.skills,
        list: gateway.listSkills as Executor["skills"]["list"],
        bundle: gateway.bundleSkills as Executor["skills"]["bundle"],
        read: gateway.readSkill as Executor["skills"]["read"],
      },
      schedules: {
        ...executor.schedules,
        list: none(executor.schedules.list),
        definitions: none(executor.schedules.definitions),
      },
      webhooks: {
        ...executor.webhooks,
        list: none(executor.webhooks.list),
        sources: none(executor.webhooks.sources),
        definitions: none(executor.webhooks.definitions),
      },
      apps: {
        ...executor.apps,
        workflows: { ...executor.apps.workflows, list: none(executor.apps.workflows.list) },
        workflowRuns: {
          ...executor.apps.workflowRuns,
          list: emptyPage(executor.apps.workflowRuns.list),
        },
        get: shown.apps.get,
        list: shown.apps.list,
        versions: ((input: Parameters<Executor["apps"]["versions"]>[0]) =>
          Effect.flatMap(executor.apps.versions(input), (today): Effect.Effect<unknown, unknown> =>
            today.length > 0 || kept === undefined
              ? Effect.succeed(today)
              : Effect.flatMap(isNew(input.app), (yes): Effect.Effect<unknown, unknown> =>
                  !yes
                    ? Effect.succeed(today)
                    : Effect.gen(function* () {
                        const app = yield* executor.apps.get({ app: input.app });
                        const versions = yield* kept
                          .list(app.id)
                          .pipe(Effect.orElseSucceed(() => []));
                        return versions.map((version) => ({
                          id: VersionId.make(version.id),
                          code: app.code,
                          owner: version.owner,
                          createdAt: new Date(version.createdAt),
                          fileCount: Math.max(1, version.fileCount),
                        }));
                      }),
                ),
          )) as unknown as Executor["apps"]["versions"],
        source: ((input: Parameters<Executor["apps"]["source"]>[0]) =>
          todayFirst(input.app, executor.apps.source(input), (): Effect.Effect<unknown, unknown> =>
            kept === undefined
              ? executor.apps.source(input)
              : Effect.map(keptVersion(executor, input.app, input.version), ({ app, version }) => ({
                  ...metadataOf(app.code, version),
                  files: version.files,
                })),
          )) as unknown as Executor["apps"]["source"],
        version: ((input: Parameters<Executor["apps"]["version"]>[0]) =>
          todayFirst(
            input.app,
            executor.apps.version(input),
            (): Effect.Effect<unknown, unknown> =>
              kept === undefined
                ? executor.apps.version(input)
                : Effect.map(
                    keptVersion(executor, input.app, input.version),
                    ({ app, version }) => ({
                      ...metadataOf(app.code, version),
                      requirements: { accounts: {} },
                    }),
                  ),
          )) as unknown as Executor["apps"]["version"],
      },
    };
  };

  const databaseFullOf = (app: AppId) =>
    plane.host.pipe(
      Effect.flatMap((running) => running.running(app)),
      Effect.map((build) =>
        build?.databaseFull === undefined || build.databaseFull === null
          ? null
          : { ...build.databaseFull, at: new Date(build.databaseFull.at) },
      ),
      Effect.catch((error) =>
        Effect.logWarning("The app host did not say whether an app's database is full", {
          app,
          reason: String(error),
        }).pipe(Effect.as(null)),
      ),
    );

  const facts = (app: AppId): Effect.Effect<AppFacts | undefined> =>
    Effect.gen(function* () {
      const deployment = yield* active(app);
      if (deployment === undefined) return undefined;
      const sdk = yield* host.apps.get({ app }).pipe(Effect.option);
      if (
        Option.isSome(sdk) &&
        sdk.value.activeVersion !== null &&
        sdk.value.activeVersion !== deployment.id
      )
        return undefined;
      const databaseFull = yield* databaseFullOf(app);
      const address = yield* addressOf(app);
      return {
        format: "next" as const,
        address,
        deployedAt: deployment.created_at,
        needsSetup: setupOf(deployment),
        databaseFull,
      };
    });

  const setup: Effect.Effect<ReadonlyArray<AppSetup>> = Effect.map(activeAll, (deployments) =>
    deployments.flatMap((deployment) => {
      const needed = setupOf(deployment);
      return needed === null ? [] : [needed];
    }),
  );

  return { view, facts, setup };
};

export type AppsHostDashboard = ReturnType<typeof appsHostDashboard>;
