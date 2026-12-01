import { Config, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { NewFormatAppsOff } from "./apps.ts";
import { StorageError, type AppId } from "./shared.ts";
import type { Executor } from "./executor.ts";
import {
  SourceError,
  appsMajorOfSource,
  fitsTodaysLimits,
  isNewFormatMajor,
  isServedAsIsPath,
  isTextFile,
  type SourceFile,
} from "./source.ts";
import { VersionBuildFailed } from "./version.ts";

/** The setting that switches new-format apps on for a local or self-host Executor. */
export const appsPlatformSetting = "EXECUTOR_APPS_PLATFORM";

/** Whether new-format apps are on: only when the setting is exactly `true`; off when unset. */
export const appsPlatformOn: Effect.Effect<boolean> = Config.String(appsPlatformSetting).pipe(
  Config.withDefault(""),
  Effect.map((value) => value === "true"),
  Effect.orElseSucceed(() => false),
);

/** What an Executor with new-format apps off answers a new-format app's deploy. */
export const appsPlatformOff = `New-format apps are switched off on this Executor. An administrator turns them on with ${appsPlatformSetting}=true.`;

const refused = (owner: VersionBuildFailed["owner"], name: string) =>
  new VersionBuildFailed({ owner, name, reason: appsPlatformOff, message: appsPlatformOff });

/**
 * A file only a new-format source may hold: a binary or stored file outside `ui/public/`, such as
 * a built page under `ui/dist/`. Today's rule refuses it.
 */
const outsideTodaysRule = (files: ReadonlyArray<SourceFile>) =>
  files.some((file) => !isTextFile(file) && !isServedAsIsPath(false, file.path));

/**
 * The executor of a host with new-format apps off: a deploy of a source whose `package.json`
 * names `apps` 2 or later fails with `appsPlatformOff` before anything is built or written;
 * every other source deploys as it does today. A create or a save holds files to today's rule,
 * as before new-format apps existed: one with a binary file outside `ui/public/` fails as an
 * invalid source and saves nothing.
 */
export const refusingNewFormat = (
  executor: Executor,
  held?: (app: AppId) => Effect.Effect<boolean, StorageError>,
): Executor => ({
  ...executor,
  apps: {
    ...executor.apps,
    remove: (input) =>
      held === undefined
        ? executor.apps.remove(input)
        : Effect.flatMap(held(input.app), (kept) =>
            kept
              ? Effect.fail(new NewFormatAppsOff({ app: input.app }))
              : executor.apps.remove(input),
          ),
    create: (input) =>
      outsideTodaysRule(input.files)
        ? Effect.fail(new SourceError({ reason: "invalid-source" }))
        : !fitsTodaysLimits(input.files)
          ? Effect.fail(new SourceError({ reason: "limit" }))
          : executor.apps.create(input),
    commit: (input) =>
      outsideTodaysRule(input.files)
        ? Effect.fail(new SourceError({ reason: "invalid-source" }))
        : !fitsTodaysLimits(input.files)
          ? Effect.fail(new SourceError({ reason: "limit" }))
          : executor.apps.commit(input),
    deploy: (input) =>
      input.app === undefined
        ? isNewFormatMajor(appsMajorOfSource(input.files))
          ? Effect.fail(refused(input.owner, input.name))
          : executor.apps.deploy(input)
        : executor.apps.deployChecked({ ...input, app: input.app }, (app, files) =>
            isNewFormatMajor(appsMajorOfSource(files))
              ? Effect.fail(refused(app.owner, app.name))
              : Effect.void,
          ),
  },
});

/**
 * Whether the app host still holds an app's deployment, read with new-format apps off: false when
 * the app host's tables were never created.
 */
export const appsHostHolds =
  (sql: SqlClient.SqlClient) =>
  (app: AppId): Effect.Effect<boolean, StorageError> =>
    Effect.gen(function* () {
      const [present] = yield* sql<{
        readonly present: boolean;
      }>`select to_regclass('apps_host_deployments') is not null as present`;
      if (present?.present !== true) return false;
      const [row] = yield* sql<{
        readonly held: boolean;
      }>`select exists (select 1 from apps_host_deployments where app = ${app}) as held`;
      return row?.held === true;
    }).pipe(Effect.mapError(() => new StorageError()));
