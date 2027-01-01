import { expect } from "@effect/vitest";
import type { ApiDriver, ApiResponse, ApiShaping } from "@executor-js/lab";
import { Effect, type Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { appFiles } from "../../src/implementation/fixtures.ts";
import { managedAppLeftOut } from "./managed.ts";

export const lateRepository: ApiShaping = {
  unsettled: [
    {
      field: "repository",
      because:
        "the server fills it in some time after the request that made or changed the app returns",
    },
  ],
};

export const listShaping = (api: ApiDriver): ApiShaping => ({
  unorderedBy: { key: "name" },
  ...lateRepository,
  ...(api.host === "local" ? {} : { leftOut: [managedAppLeftOut(api)] }),
});

export const Framework = Schema.Struct({ version: Schema.String });
export const AppRecord = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  activeVersion: Schema.optional(Schema.NullOr(Schema.String)),
});
const History = Schema.Array(Schema.Struct({ commit: Schema.String, message: Schema.String }));
const Workspace = Schema.Struct({ revision: Schema.Struct({ commit: Schema.String }) });

export const initializeExecutorRepository = (url: string, key: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const get = <A>(path: string, schema: Schema.Decoder<A>) =>
      HttpClientRequest.get(`${url}${path}`).pipe(
        HttpClientRequest.bearerToken(key),
        HttpClient.execute,
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
      );
    const apps = yield* get("/v1/apps", Schema.Array(AppRecord));
    const executor = apps.find((app) => app.slug === "executor");
    if (executor === undefined) return yield* Effect.die(new Error("Local has no Executor app"));
    const history = yield* get(`/v1/apps/${executor.id}/history`, History);
    expect(history.length).toBeGreaterThan(0);
  });

export const decoded = <A, I>(response: ApiResponse, schema: Schema.Codec<A, I>) =>
  Schema.decodeUnknownEffect(schema)(response.body);

export const answers = (response: ApiResponse, status: number) =>
  Effect.sync(() =>
    expect(`${response.request} answered ${response.status}`).toBe(
      `${response.request} answered ${status}`,
    ),
  );

export const isLocal = (api: ApiDriver) => api.host === "local";

export const frameworkPath = (api: ApiDriver) =>
  isLocal(api) ? "/api/framework" : `${api.base}/framework`;

export const sourceFiles = (files: Readonly<Record<string, string>>) =>
  Object.entries(files).map(([path, content]) => ({ path, content }));

export const frameworkVersion = (api: ApiDriver) =>
  Effect.gen(function* () {
    const release = yield* api.request("GET", `${frameworkPath(api)}/release`);
    yield* answers(release, 200);
    return (yield* decoded(release, Framework)).version;
  });

export const createApp = (
  api: ApiDriver,
  name: string,
  files: Readonly<Record<string, string>>,
  shaping: ApiShaping = lateRepository,
) =>
  Effect.gen(function* () {
    const created = yield* api.request("POST", isLocal(api) ? "/v1/apps" : `${api.base}/apps`, {
      body: { ...(isLocal(api) ? { owner: "local" } : {}), name, files: sourceFiles(files) },
      ...shaping,
    });
    yield* answers(created, 200);
    return yield* decoded(created, AppRecord);
  });

export const createGreeter = (api: ApiDriver, name = "Greeter") =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    return yield* createApp(api, name, appFiles(version));
  });

export const appsPath = (api: ApiDriver) => `${api.base}/apps`;

export const historyPath = (api: ApiDriver, app: string) =>
  isLocal(api) ? `/v1/apps/${app}/history` : `${api.base}/apps/${app}/history`;

export const readHistory = (api: ApiDriver, app: string, shaping: ApiShaping = {}) =>
  Effect.gen(function* () {
    const history = yield* api.request("GET", historyPath(api, app), shaping);
    yield* answers(history, 200);
    return yield* decoded(history, History);
  });

export const workingCommit = (api: ApiDriver, app: string, shaping: ApiShaping = {}) =>
  Effect.gen(function* () {
    const workspace = yield* api.request(
      "GET",
      isLocal(api) ? `/v1/apps/${app}/workspace` : `${api.base}/apps/${app}/workspace`,
      shaping,
    );
    yield* answers(workspace, 200);
    return (yield* decoded(workspace, Workspace)).revision.commit;
  });

export const deployLatest = (api: ApiDriver, app: string) =>
  Effect.gen(function* () {
    const commit = yield* workingCommit(api, app);
    const deployed = yield* api.request(
      "POST",
      isLocal(api) ? "/v1/apps/deploy" : `${api.base}/apps/${app}/deploy`,
      {
        body: isLocal(api) ? { owner: "local", app, commit } : { commit },
        ...lateRepository,
      },
    );
    yield* answers(deployed, 200);
    return deployed;
  });

export const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) }),
  version: Schema.Struct({ id: Schema.String }),
});

const DeployedApp = Schema.Struct({
  id: Schema.String,
  activeVersion: Schema.NullOr(Schema.String),
});

export const deployNew = (api: ApiDriver, name: string, files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const deployed = yield* api.request(
      "POST",
      isLocal(api) ? "/v1/apps/deploy" : `${api.base}/apps/deploy`,
      {
        body: { ...(isLocal(api) ? { owner: "local" } : {}), name, files: sourceFiles(files) },
        ...lateRepository,
      },
    );
    yield* answers(deployed, 200);
    const shown = yield* decoded(deployed, Schema.Union([Deployed, DeployedApp]));
    return "app" in shown ? shown.app : shown;
  });

export const counterIndex = `import { defineApp, mutation, object, query, router } from "apps";

const total = (ctx) => ctx.sql.exec("SELECT COUNT(*) AS total FROM marks").one().total;

const add = mutation({ description: "Add one mark to the tally", input: object({}) }, async (ctx) => {
  ctx.sql.exec("INSERT INTO marks (at) VALUES (?)", 1);
  return { total: total(ctx) };
});

const count = query({ description: "Count the marks on the tally", input: object({}) }, async (ctx) => ({
  total: total(ctx),
}));

export default defineApp({}, { tools: router({ add, count }) });
`;

export const counterFiles = (version: string) => ({
  "index.ts": counterIndex,
  "migrations/0001_marks.sql": "CREATE TABLE marks (at INTEGER NOT NULL);\n",
  "package.json": `${JSON.stringify({ name: "counter", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
});
