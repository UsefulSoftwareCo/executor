import { settles } from "@executor-js/ui/hooks/settle";
import { Data, Option } from "effect";
import { AsyncResult, Atom, AtomHttpApi } from "effect/reactivity";
import { hydrated } from "@executor-js/ui/contracts/http";
import type { AppId } from "@executor-js/sdk";
import type { OrganizationReference } from "@executor-js/hosted-server/organization";
import {
  AppPagesApi,
  HostedAppsHostApi,
  HostedRecordsApi,
} from "@executor-js/hosted-server/apps-host/contracts";
import { organizationHttpClient } from "./organization-reference.ts";
import { DashboardRuntime } from "./telemetry.ts";

export class AppsHostClient extends AtomHttpApi.Service<AppsHostClient>()("HostedAppsHostClient", {
  api: HostedAppsHostApi,
  httpClient: organizationHttpClient,
  runtime: DashboardRuntime,
}) {}

export class RecordsClient extends AtomHttpApi.Service<RecordsClient>()("HostedRecordsClient", {
  api: HostedRecordsApi,
  httpClient: organizationHttpClient,
  runtime: DashboardRuntime,
}) {}

class AppKey extends Data.Class<{
  readonly organization: OrganizationReference;
  readonly app: AppId;
}> {}
class RunsKey extends Data.Class<{
  readonly organization: OrganizationReference;
  readonly app: AppId;
  readonly caller: string | undefined;
  readonly forUser: string | undefined;
}> {}
class RunKey extends Data.Class<{
  readonly organization: OrganizationReference;
  readonly app: AppId;
  readonly run: string;
}> {}
class TraceKey extends Data.Class<{
  readonly organization: OrganizationReference;
  readonly app: AppId;
  readonly trace: string;
}> {}

export const runControlKeys = (app: AppId) => ({ runs: [app] });

const facts = Atom.family((key: AppKey) =>
  AppsHostClient.query(
    "appHost",
    "facts",
    hydrated({ params: { organization: key.organization, app: key.app } }),
  ).pipe(settles),
);

type AppSetup = AsyncResult.AsyncResult.Success<Atom.Type<ReturnType<typeof facts>>>["needsSetup"];

const setup = Atom.family((key: AppKey) =>
  Atom.map(facts(key), (result): AsyncResult.AsyncResult<AppSetup> =>
    AsyncResult.isInitial(result)
      ? AsyncResult.initial(result.waiting)
      : AsyncResult.success(
          Option.match(AsyncResult.value(result), {
            onNone: () => null,
            onSome: ({ needsSetup }) => needsSetup,
          }),
          { waiting: result.waiting },
        ),
  ),
);
export const appSetupAtom = (key: ConstructorParameters<typeof AppKey>[0]) =>
  setup(new AppKey(key));
export const noAppSetupAtom = Atom.make<AsyncResult.AsyncResult<AppSetup>>(
  AsyncResult.success(null),
);

export const appsWaitingForSetupAtom = Atom.family((organization: OrganizationReference) =>
  AppsHostClient.query("appHost", "setup", hydrated({ params: { organization } })).pipe(settles),
);

const runs = Atom.family((key: RunsKey) =>
  RecordsClient.query("appRuns", "list", {
    ...hydrated({
      params: { organization: key.organization, app: key.app },
      query: {
        ...(key.caller === undefined ? {} : { caller: key.caller }),
        ...(key.forUser === undefined ? {} : { forUser: key.forUser }),
      },
    }),
    reactivityKeys: runControlKeys(key.app),
  }).pipe(settles),
);
export const hostedRunsAtom = (
  key: ConstructorParameters<typeof AppKey>[0] & {
    readonly caller?: string | undefined;
    readonly forUser?: string | undefined;
  },
) => runs(new RunsKey({ ...key, caller: key.caller, forUser: key.forUser }));

const run = Atom.family((key: RunKey) =>
  RecordsClient.query("appRuns", "get", {
    params: { organization: key.organization, app: key.app, run: key.run },
    reactivityKeys: runControlKeys(key.app),
  }).pipe(settles),
);
export const hostedRunAtom = (key: ConstructorParameters<typeof RunKey>[0]) => run(new RunKey(key));

export const hostedCancelRunAtom = RecordsClient.mutation("appRuns", "cancel");
export const hostedRerunRunAtom = RecordsClient.mutation("appRuns", "rerun");

const calls = Atom.family((key: AppKey) =>
  RecordsClient.query(
    "appRecords",
    "calls",
    hydrated({ params: { organization: key.organization, app: key.app }, query: {} }),
  ).pipe(settles),
);
export const hostedCallsAtom = (key: ConstructorParameters<typeof AppKey>[0]) =>
  calls(new AppKey(key));

const trace = Atom.family((key: TraceKey) =>
  RecordsClient.query("appRecords", "trace", {
    params: { organization: key.organization, app: key.app, trace: key.trace },
    query: {},
  }).pipe(settles),
);
export const hostedTraceAtom = (key: ConstructorParameters<typeof TraceKey>[0]) =>
  trace(new TraceKey(key));

export class AppPagesClient extends AtomHttpApi.Service<AppPagesClient>()("HostedAppPagesClient", {
  api: AppPagesApi,
  httpClient: organizationHttpClient,
  runtime: DashboardRuntime,
}) {}

export const appPageKeys = (app: string) => ({ appPages: [app] });
export const hostedAppAccountsAtom = Atom.family((app: AppId) =>
  AppPagesClient.query("appPages", "accounts", {
    ...hydrated({ params: { app } }),
    reactivityKeys: appPageKeys(app),
  }).pipe(settles),
);
export const hostedAppSettingsAtom = Atom.family((app: AppId) =>
  AppPagesClient.query("appPages", "settings", {
    ...hydrated({ params: { app } }),
    reactivityKeys: appPageKeys(app),
  }).pipe(settles),
);
export const hostedConnectAccountAtom = AppPagesClient.mutation("appPages", "connect");
export const hostedLinkAccountAtom = AppPagesClient.mutation("appPages", "link");
export const hostedUnlinkAccountAtom = AppPagesClient.mutation("appPages", "unlink");
export const hostedCheckAccountAtom = AppPagesClient.mutation("appPages", "checkAccount");
export const hostedRetryHookAtom = AppPagesClient.mutation("appPages", "retryHook");
export const hostedSetSettingAtom = AppPagesClient.mutation("appPages", "setSetting");
export const hostedCheckSettingAtom = AppPagesClient.mutation("appPages", "checkSetting");
export const connectionReturnPath = (connection: string) =>
  `/dashboard/api/apps-host/connections/${encodeURIComponent(connection)}/return`;
