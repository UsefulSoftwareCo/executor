import { expect } from "@effect/vitest";
import type { ApiDriver } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { addGreeter, appFiles, greeterIndex } from "../src/implementation/fixtures.ts";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import {
  commit,
  copy,
  create,
  deploy,
  get,
  list,
  remove,
  rename,
} from "../src/journeys/api-apps.ts";
import {
  AppRecord,
  answers,
  appsPath,
  createGreeter,
  decoded,
  deployLatest,
  frameworkPath,
  frameworkVersion,
  isLocal,
  lateRepository,
  listShaping,
  readHistory,
  sourceFiles,
  workingCommit,
} from "./support/api-apps.ts";
import { openSignedIn } from "./support/hosted.ts";
import { createGreeter as createHostedGreeter } from "./support/hosted-apps.ts";

const wrongKey = { label: "a key this server never issued", value: Redacted.make("not-a-key") };
const Listed = Schema.Array(AppRecord);
const Searched = Schema.Struct({ items: Schema.Array(Schema.Struct({ symbol: Schema.String })) });
const Described = Schema.Struct({ entry: Schema.Struct({ symbol: Schema.String }) });
const Tagged = Schema.Struct({ _tag: Schema.String });
const Deployed = Schema.Struct({
  app: Schema.Struct({ activeVersion: Schema.NullOr(Schema.String) }),
  version: Schema.Struct({ id: Schema.String }),
});
const commitIdsBySecond = {
  unsettled: [
    {
      field: "commit",
      because:
        "a commit's id comes from its content and the second it was made, so the copy's first commit has the original's id when both land in the same second",
    },
    {
      field: "expected",
      because: "it is the copy's first commit, whose id may be the original's (see commit)",
    },
  ],
};

const Versions = Schema.Array(Schema.Struct({ id: Schema.String }));

const listedNames = (api: ApiDriver) =>
  Effect.gen(function* () {
    const listed = yield* api.request("GET", appsPath(api), listShaping(api));
    yield* answers(listed, 200);
    return yield* decoded(listed, Listed);
  });

const refusedWith = (response: { readonly body: unknown }, tag: string) =>
  Schema.decodeUnknownEffect(Tagged)(response.body).pipe(
    Effect.map((error) => expect(error._tag).toBe(tag)),
  );

const otherOrganizationRefused = (api: ApiDriver, hosted: HostedPerson, app: string) =>
  Effect.gen(function* () {
    if (hosted.product === "self-host") {
      const elsewhere = yield* api.request(
        "GET",
        `/api/organizations/an-organization-that-is-not-yours/apps/${app}`,
      );
      yield* answers(elsewhere, 403);
      return;
    }
    const other = yield* hosted.otherOrganization;
    const theirs = yield* api.request("GET", `${api.base}/apps/${app}`, {
      credential: { label: "the other organization's token", value: other.apiKey },
    });
    yield* answers(theirs, 403);
    const mine = yield* api.request("GET", `/api/organizations/${other.organization.id}/apps`);
    yield* answers(mine, 403);
  });

const createAndSee = (api: ApiDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const search = yield* api.request("GET", `${frameworkPath(api)}/search?text=defineApp`);
    yield* answers(search, 200);
    const found = yield* decoded(search, Searched);
    expect(found.items.map((item) => item.symbol)).toContain("apps.defineApp");
    const described = yield* api.request(
      "GET",
      `${frameworkPath(api)}/describe?symbol=apps.defineApp`,
    );
    yield* answers(described, 200);
    expect((yield* decoded(described, Described)).entry.symbol).toBe("apps.defineApp");
    const app = yield* createApp(api, version);
    expect(app.activeVersion ?? null).toBeNull();
    const apps = yield* listedNames(api);
    expect(apps.map((entry) => entry.id)).toContain(app.id);
    return app;
  });

const createApp = (api: ApiDriver, version: string) =>
  Effect.gen(function* () {
    const created = yield* api.request("POST", isLocal(api) ? "/v1/apps" : appsPath(api), {
      body: {
        ...(isLocal(api) ? { owner: "local" } : {}),
        name: "Greeter",
        files: sourceFiles(appFiles(version)),
      },
      ...lateRepository,
    });
    yield* answers(created, 200);
    return yield* decoded(created, AppRecord);
  });

journey(create.local, ({ api, local, web }) =>
  Effect.gen(function* () {
    yield* createAndSee(api);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the new app on the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter" }).waitFor(),
    );
    const tree = yield* web.checkpoint("shown");
    expect(tree).toContain('link "Open Greeter, not deployed yet"');
  }),
);

for (const declaration of [create.cloud, create.selfHost])
  journey(declaration, ({ api, hosted, web }) =>
    Effect.gen(function* () {
      const app = yield* createAndSee(api);
      yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/apps/${app.id}`);
      yield* web.act("see the new app's own page", (page) =>
        page.getByRole("heading", { level: 1, name: /Greeter/u }).waitFor(),
      );
      const tree = yield* web.checkpoint("shown");
      expect(tree).toContain("Greeter");
    }),
  );

const listBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const apps = yield* listedNames(api);
    expect(apps.map((app) => app.name)).toContain("Greeter");
    const missing = yield* api.request("GET", appsPath(api), { credential: "none" });
    yield* answers(missing, 401);
    const wrong = yield* api.request("GET", appsPath(api), { credential: wrongKey });
    yield* answers(wrong, 401);
    return apps;
  });

journey(list.local, ({ api, cli }) =>
  Effect.gen(function* () {
    const added = yield* addGreeter(cli, "Greeter");
    const apps = yield* listBody(api);
    expect(apps.map((app) => app.id)).toContain(added.id);
  }),
);

for (const declaration of [list.cloud, list.selfHost])
  journey(declaration, ({ api, hosted }) =>
    Effect.gen(function* () {
      const added = yield* createHostedGreeter(hosted);
      const apps = yield* listBody(api);
      expect(apps.map((app) => app.id)).toContain(added.id);
      yield* otherOrganizationRefused(api, hosted, added.id);
    }),
  );

const getBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const app = yield* createGreeter(api);
    const read = yield* api.request("GET", `${api.base}/apps/${app.id}`, lateRepository);
    yield* answers(read, 200);
    const shown = yield* decoded(
      read,
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        activeVersion: Schema.NullOr(Schema.String),
        requirements: Schema.Struct({ accounts: Schema.Record(Schema.String, Schema.Unknown) }),
      }),
    );
    expect(shown).toMatchObject({ id: app.id, name: "Greeter", activeVersion: null });
    const unknown = yield* api.request(
      "GET",
      `${api.base}/apps/app_00000000-0000-4000-8000-000000000000`,
    );
    yield* answers(unknown, 404);
    yield* refusedWith(unknown, "AppNotFound");
    return app;
  });

journey(get.local, ({ api }) => getBody(api).pipe(Effect.asVoid));

const renameBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const greeter = yield* createGreeter(api, "Greeter");
    yield* createGreeter(api, "Welcomer");
    const renamed = yield* api.request("PATCH", `${api.base}/apps/${greeter.id}/name`, {
      body: { name: "Salutations" },
      ...lateRepository,
    });
    yield* answers(renamed, 200);
    const read = yield* api.request("GET", `${api.base}/apps/${greeter.id}`, lateRepository);
    yield* answers(read, 200);
    expect(yield* decoded(read, AppRecord)).toMatchObject({
      name: "Salutations",
      slug: "salutations",
    });
    const taken = yield* api.request("PATCH", `${api.base}/apps/${greeter.id}/name`, {
      body: { name: "Welcomer" },
    });
    yield* answers(taken, 409);
    const unchanged = yield* api.request("GET", `${api.base}/apps/${greeter.id}`, lateRepository);
    expect((yield* decoded(unchanged, AppRecord)).name).toBe("Salutations");
    return greeter;
  });

journey(rename.local, ({ api }) =>
  Effect.gen(function* () {
    yield* renameBody(api);
    const apps = yield* listedNames(api);
    const builtIn = apps.find((app) => app.slug === "executor");
    const protectedName = yield* api.request("PATCH", `/v1/apps/${builtIn?.id ?? "missing"}/name`, {
      body: { name: "Renamed Executor" },
    });
    yield* answers(protectedName, 403);
  }),
);

for (const declaration of [rename.cloud, rename.selfHost])
  journey(declaration, ({ api }) => renameBody(api).pipe(Effect.asVoid));

const deleteBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const app = yield* createGreeter(api);
    const removed = yield* api.request("DELETE", `${api.base}/apps/${app.id}`);
    yield* answers(removed, 200);
    const apps = yield* listedNames(api);
    expect(apps.map((entry) => entry.id)).not.toContain(app.id);
    if (isLocal(api)) {
      const read = yield* api.request("GET", `${api.base}/apps/${app.id}`);
      yield* answers(read, 404);
      yield* refusedWith(read, "AppNotFound");
      const again = yield* api.request("DELETE", `${api.base}/apps/${app.id}`);
      yield* answers(again, 200);
    }
    return apps;
  });

journey(remove.local, ({ api }) =>
  Effect.gen(function* () {
    const apps = yield* deleteBody(api);
    const builtIn = apps.find((app) => app.slug === "executor");
    const kept = yield* api.request("DELETE", `/v1/apps/${builtIn?.id ?? "missing"}`);
    yield* answers(kept, 403);
  }),
);

for (const declaration of [remove.cloud, remove.selfHost])
  journey(declaration, ({ api }) => deleteBody(api).pipe(Effect.asVoid));

journey(copy.local, ({ api, local, web }) =>
  Effect.gen(function* () {
    const original = yield* createGreeter(api);
    yield* deployLatest(api, original.id);
    const copied = yield* api.request("POST", "/v1/apps/copies", {
      body: { owner: "local", from: original.id, name: "Greeter copy" },
      ...lateRepository,
    });
    yield* answers(copied, 200);
    const copyId = (yield* decoded(copied, AppRecord)).id;
    const apps = yield* listedNames(api);
    expect(apps.map((app) => app.name)).toEqual(
      expect.arrayContaining(["Greeter", "Greeter copy"]),
    );
    const version = yield* frameworkVersion(api);
    const base = yield* workingCommit(api, copyId, commitIdsBySecond);
    const saved = yield* api.request("POST", `/v1/apps/${copyId}/commits`, {
      body: {
        owner: "local",
        expected: base,
        message: "Greet in French",
        files: sourceFiles({
          ...appFiles(version),
          "index.ts": greeterIndex.replace("Hello", "Bonjour"),
        }),
      },
      ...commitIdsBySecond,
    });
    yield* answers(saved, 200);
    const copyHistory = yield* readHistory(api, copyId, commitIdsBySecond);
    const originalHistory = yield* readHistory(api, original.id, commitIdsBySecond);
    expect(copyHistory.map((entry) => entry.message)).toEqual(["Greet in French", "Create app"]);
    expect(originalHistory.map((entry) => entry.message)).toEqual(["Create app"]);
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the copy on the Apps page", (page) =>
      page.getByRole("link", { name: "Open Greeter copy" }).waitFor(),
    );
    const tree = yield* web.checkpoint("listed");
    expect(tree).toContain('link "Open Greeter copy"');
  }),
);

const commitBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const app = yield* createGreeter(api);
    const deployed = yield* decoded(yield* deployLatest(api, app.id), Deployed);
    const base = yield* workingCommit(api, app.id);
    const files = sourceFiles({
      ...appFiles(version),
      "index.ts": greeterIndex.replace("Hello", "Bonjour"),
    });
    const saved = yield* api.request("POST", `${api.base}/apps/${app.id}/commits`, {
      body: {
        ...(isLocal(api) ? { owner: "local" } : {}),
        expected: base,
        message: "Greet in French",
        files,
      },
    });
    yield* answers(saved, 200);
    const history = yield* readHistory(api, app.id);
    expect(history[0]?.message).toBe("Greet in French");
    const read = yield* api.request("GET", `${api.base}/apps/${app.id}`, lateRepository);
    expect((yield* decoded(read, AppRecord)).activeVersion).toBe(deployed.version.id);
    const stale = yield* api.request("POST", `${api.base}/apps/${app.id}/commits`, {
      body: {
        ...(isLocal(api) ? { owner: "local" } : {}),
        expected: base,
        message: "Greet in Spanish",
        files: sourceFiles({
          ...appFiles(version),
          "index.ts": greeterIndex.replace("Hello", "Hola"),
        }),
      },
    });
    yield* answers(stale, 409);
    const after = yield* readHistory(api, app.id);
    expect(after.map((entry) => entry.message)).not.toContain("Greet in Spanish");
  });

for (const declaration of [commit.local, commit.cloud, commit.selfHost])
  journey(declaration, ({ api }) => commitBody(api));

const deployBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const app = yield* createGreeter(api);
    const deployed = yield* decoded(yield* deployLatest(api, app.id), Deployed);
    expect(deployed.app.activeVersion).toBe(deployed.version.id);
    const versions = yield* api.request("GET", `${api.base}/apps/${app.id}/versions`);
    yield* answers(versions, 200);
    expect((yield* decoded(versions, Versions)).map((entry) => entry.id)).toEqual([
      deployed.version.id,
    ]);
    const base = yield* workingCommit(api, app.id);
    const broken = yield* api.request("POST", `${api.base}/apps/${app.id}/commits`, {
      body: {
        ...(isLocal(api) ? { owner: "local" } : {}),
        expected: base,
        message: "Call a tool that does not exist",
        files: sourceFiles({
          ...appFiles(version),
          "index.ts": `import { defineApp, router } from "apps";\n\nexport default defineApp({}, { tools: router({ greet: missingTool }) });\n`,
        }),
      },
    });
    yield* answers(broken, 200);
    const refused = yield* api.request(
      "POST",
      isLocal(api) ? "/v1/apps/deploy" : `${api.base}/apps/${app.id}/deploy`,
      {
        body: isLocal(api)
          ? { owner: "local", app: app.id, commit: yield* workingCommit(api, app.id) }
          : { commit: yield* workingCommit(api, app.id) },
      },
    );
    yield* answers(refused, 422);
    const read = yield* api.request("GET", `${api.base}/apps/${app.id}`, lateRepository);
    expect((yield* decoded(read, AppRecord)).activeVersion).toBe(deployed.version.id);
  });

for (const declaration of [deploy.local, deploy.cloud, deploy.selfHost])
  journey(declaration, ({ api }) => deployBody(api));
