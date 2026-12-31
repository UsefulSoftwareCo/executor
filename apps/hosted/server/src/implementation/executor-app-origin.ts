import {
  AccountId,
  AppId,
  sourceFilesEqual,
  sourceText,
  StorageError,
  VersionId,
  type Executor,
  type SourceFiles,
} from "@executor-js/sdk/core";
import { Cause, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import type { HostedApiDocument } from "../contracts/api.ts";
import { OrganizationId, organizationOwner } from "../contracts/organization.ts";
import { suppliedByExecutor } from "./executor-app-links.ts";

const executorApp = Effect.promise(() => import("./executor-app.ts"));

const Installed = Schema.Struct({
  organization: OrganizationId,
  app: AppId,
  deployment: Schema.NullOr(VersionId),
});

export type DefaultAppMove =
  | "current"
  | "move"
  | "moved"
  | "edited"
  | "unknown"
  | "undeployed"
  | "conflict"
  | "build-failed"
  | "removed";

const unfinishedMoves = ["failed", "conflict", "build-failed"];

export const defaultAppMoveMessage = (from: string, to: string) =>
  `Move the Executor app from ${from} to ${to}\n\nThe server's public URL changed, so Executor regenerated this app for the new URL. It was unedited.`;

const discovered = /\bdiscover"?\s*:\s*"([^"]+)\/api"/u;

export const discoveredOrigin = (files: SourceFiles) => {
  const provider = sourceText(files, "provider.ts");
  return provider === undefined ? undefined : discovered.exec(provider)?.[1];
};

const recordDeployment = (organization: OrganizationId, deployment: VersionId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`update "organization" set metadata = jsonb_set(
        metadata::jsonb, '{executorDefaults,deployment}', to_jsonb(${deployment}::text)
      )::text where id = ${organization}`;
  }).pipe(Effect.mapError(() => new StorageError()));

const recordOrigin = (organization: OrganizationId, origin: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`update "organization" set metadata = jsonb_set(
        metadata::jsonb, '{executorDefaults,origin}', to_jsonb(${origin}::text)
      )::text where id = ${organization}`;
  }).pipe(Effect.mapError(() => new StorageError()));

const moveDefaultApp = (
  executor: Executor,
  resourceOrigin: string,
  document: Effect.Effect<HostedApiDocument>,
  installed: typeof Installed.Type,
  mode: "report" | "apply",
) =>
  Effect.gen(function* () {
    const owner = organizationOwner(installed.organization);
    const target = { owner, app: installed.app };
    const app = yield* executor.apps.get(target);
    if (app.activeVersion === null) return "undeployed" as const;
    const running = yield* executor.apps.source(target);
    if (running.id !== app.activeVersion) return "conflict" as const;
    const from = discoveredOrigin(running.files);
    if (from === undefined) return "unknown" as const;
    if (mode === "report")
      return from === resourceOrigin ? ("current" as const) : ("move" as const);
    const workspace = yield* executor.apps.workspace(target);
    const { defaultExecutorAppSource } = yield* executorApp;
    const generated = (origin: string) =>
      Effect.flatMap(document, (read) => defaultExecutorAppSource(origin, read)).pipe(
        Effect.map((source) => source.files),
      );
    const recorded = installed.deployment === running.id;
    const mainCurrent = sourceFilesEqual(workspace.files, running.files);
    const mainBehind = Effect.gen(function* () {
      const earlier = (yield* executor.apps.versions(target)).filter(
        (version) => version.createdAt.getTime() < running.createdAt.getTime(),
      );
      for (const version of earlier) {
        const files = (yield* executor.apps.source({ ...target, version: version.id })).files;
        if (sourceFilesEqual(workspace.files, files)) return true;
      }
      return false;
    });
    const commit = (to: SourceFiles, origin: string) =>
      executor.apps
        .commit({
          ...target,
          expected: workspace.revision.commit,
          files: to,
          message: defaultAppMoveMessage(origin, resourceOrigin),
        })
        .pipe(
          Effect.catchTag("SourceError", (error) =>
            error.reason === "conflict"
              ? Effect.logWarning("Executor app main changed during its move", installed.app)
              : Effect.fail(error),
          ),
        );

    if (from === resourceOrigin) {
      if (recorded && mainCurrent) return "current" as const;
      if (!sourceFilesEqual(running.files, yield* generated(from))) return "current" as const;
      if (!recorded) yield* recordDeployment(installed.organization, running.id);
      if (!mainCurrent && (yield* mainBehind))
        yield* commit(running.files, discoveredOrigin(workspace.files) ?? from);
      return "current" as const;
    }
    const managed = recorded || sourceFilesEqual(running.files, yield* generated(from));
    if (!managed || !(mainCurrent || (yield* mainBehind))) {
      yield* Effect.logWarning(
        `The Executor app was edited, so it still uses ${from}. Change ${from} to ${resourceOrigin} in its provider.ts, index.ts and openapi.json, then deploy it.`,
        installed.app,
      );
      return "edited" as const;
    }
    const next = yield* generated(resourceOrigin);
    const deployed = yield* executor.apps
      .deployReplacing({ ...target, files: next, expectedVersion: running.id })
      .pipe(
        suppliedByExecutor,
        Effect.map((result) => result.app),
        Effect.catchTags({
          VersionBuildFailed: (error) =>
            Effect.logWarning(
              "Executor app does not build for its new URL",
              installed.app,
              error,
            ).pipe(Effect.as("build-failed" as const)),
          BuildUnanswered: () => Effect.succeed("build-failed" as const),
          AppVersionChanged: () => Effect.succeed("conflict" as const),
        }),
      );
    if (typeof deployed === "string") return deployed;
    yield* recordDeployment(installed.organization, deployed.activeVersion);
    yield* commit(next, from);
    return "moved" as const;
  }).pipe(
    Effect.catchTag("AppNotFound", () => Effect.succeed("removed" as const)),
    Effect.map((outcome): DefaultAppMove => outcome),
    Effect.tap((outcome) => Effect.annotateCurrentSpan("executor.default_app.move", outcome)),
    Effect.withSpan("hosted.defaultApp.followOrigin", {
      attributes: { "app.id": installed.app, "executor.default_app.mode": mode },
    }),
  );

const Refitted = Schema.Struct({ account: AccountId, moved: Schema.Boolean });

const refitManagedAccounts = (mode: "report" | "apply") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [store] =
      yield* sql`select to_regclass('apps_host_account_links') is not null as present`;
    const linkedToAnAgentApp =
      store?.present === true
        ? sql`exists (select 1 from apps_host_account_links l where l.account = a.id)`
        : sql`false`;
    const outgrown = sql`select a.id, wanted.id as provider,
        coalesce(held.definition::jsonb #> '{auth,apiKey}' = wanted.definition::jsonb #> '{auth,apiKey}', false)
          and not ${linkedToAnAgentApp}
          and not exists (select 1 from hosted_app_account_links l where l.account = a.id
            and (l.app <> app.id or l.subject is distinct from key.user_id)) as fits
      from "organization" o
      cross join lateral jsonb_each_text(
        coalesce(o.metadata::jsonb -> 'executorKeyAccounts', '{}'::jsonb)
      ) as key(user_id, account_id)
      join executor_apps app on app.id = o.metadata::jsonb -> 'executorDefaults' ->> 'app'
        and app.active_deployment = o.metadata::jsonb -> 'executorDefaults' ->> 'deployment'
      join executor_deployments d on d.id = app.active_deployment
      join executor_accounts a on a.id = key.account_id and a.owner = app.owner and a.method = 'apiKey'
      join hosted_app_account_links own on own.app = app.id and own.account = a.id
        and own.requirement = 'service' and own.subject = key.user_id
      join executor_providers held on held.id = a.provider
      join executor_providers wanted
        on wanted.id = d.requirements::jsonb -> 'accounts' -> 'service' ->> 'provider'
      where a.provider <> wanted.id`;
    const rows = yield* mode === "report"
      ? sql`select id as account, false as moved from (${outgrown}) outgrown`
      : sql`with outgrown as (${outgrown}), moved as (
            update executor_accounts a set provider = outgrown.provider
            from outgrown where a.id = outgrown.id and outgrown.fits returning a.id
          )
          select outgrown.id as account, moved.id is not null as moved
          from outgrown left join moved on moved.id = outgrown.id`;
    const accounts = yield* Schema.decodeUnknownEffect(Schema.Array(Refitted))(rows);
    if (mode === "apply")
      for (const { account, moved } of accounts)
        if (!moved)
          yield* Effect.logWarning(
            "The managed Executor account no longer fits the Executor app. It was left alone, because it is also used elsewhere or the app asks for other fields; reconnect the Executor app's account",
            account,
          );
    return accounts.length;
  }).pipe(Effect.mapError(() => new StorageError()));

const warnUnlessInterrupted =
  (message: string, subject: string) =>
  <E>(cause: Cause.Cause<E>) =>
    Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.logWarning(message, subject, cause);

export const followResourceOrigin = (
  executor: Executor,
  resourceOrigin: string,
  document: Effect.Effect<HostedApiDocument>,
  mode: "report" | "apply",
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`select id as organization,
        metadata::jsonb -> 'executorDefaults' ->> 'app' as app,
        metadata::jsonb -> 'executorDefaults' ->> 'deployment' as deployment
      from "organization"
      where metadata::jsonb -> 'executorDefaults' ->> 'app' is not null
        and (${mode} = 'report'
          or metadata::jsonb -> 'executorDefaults' ->> 'origin' is distinct from ${resourceOrigin})
      order by id`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Installed))),
      Effect.mapError(() => new StorageError()),
    );
    const outcomes: Record<string, number> = {};
    for (const installed of rows) {
      const outcome = yield* moveDefaultApp(
        executor,
        resourceOrigin,
        document,
        installed,
        mode,
      ).pipe(
        Effect.tap((moved) =>
          mode === "apply" && (moved === "current" || moved === "moved")
            ? recordOrigin(installed.organization, resourceOrigin)
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          warnUnlessInterrupted(
            "Executor app origin check failed",
            installed.app,
          )(cause).pipe(Effect.as("failed")),
        ),
      );
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }
    const outgrownAccounts = yield* refitManagedAccounts(mode);
    yield* Effect.logInfo("Executor app origin check finished", {
      mode,
      origin: resourceOrigin,
      outcomes,
      outgrownAccounts,
    });
    return mode === "apply" && !unfinishedMoves.some((outcome) => outcome in outcomes);
  }).pipe(
    Effect.catchCause((cause) =>
      warnUnlessInterrupted(
        "Executor app origin check failed",
        resourceOrigin,
      )(cause).pipe(Effect.as(false)),
    ),
    Effect.withSpan("hosted.defaultApp.followOrigin.all"),
  );
