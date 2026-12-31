import { expect } from "@effect/vitest";
import type { ApiDriver } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import {
  greetingExamples,
  greetingSkill,
  sourceFiles as appSource,
} from "../src/implementation/app-fixtures.ts";
import { journey, type HostedPerson } from "../src/implementation/harness.ts";
import {
  activity,
  call,
  context,
  data,
  pair,
  publish,
  resume,
  skills,
  tools,
  workflows,
} from "../src/journeys/api-runtime.ts";
import {
  answers,
  counterFiles,
  createApp,
  decoded,
  deployLatest,
  deployNew,
  frameworkVersion,
  isLocal,
  lateRepository,
  workingCommit,
} from "./support/api-apps.ts";
import { notebookFiles } from "./support/notebook.ts";
import { greeterIndex as greeterSource } from "../src/implementation/fixtures.ts";

const wrongKey = { label: "a key this server never issued", value: Redacted.make("not-a-key") };
const Tagged = Schema.Struct({ _tag: Schema.String });
const Named = Schema.Struct({ name: Schema.String });

const appPath = (api: ApiDriver, app: string) => `${api.base}/apps/${app}`;

const largeCatalog = `import { defineApp, dynamicSkills } from "apps";

export default defineApp({}, {
  dynamicSkills: dynamicSkills({
    list: () => [{
      name: "atlas",
      description: "An illustrated guide",
      files: [
        { path: "SKILL.md", content: "See [the appendix](appendix.md)." },
        ...Array.from({ length: 10 }, (_, i) => ({
          path: "chapter-" + i + ".md",
          content: "Chapter — " + i + '""\\r\\n'.repeat(475_000),
        })),
        { path: "appendix.md", content: "The last page 📖" },
      ],
    }],
  }),
});
`;

const skillsBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const deployed = yield* deployNew(api, "Greeter", appSource(version, { skill: true }));
    const app = deployed.id;
    const listed = yield* api.request("GET", `${appPath(api, app)}/skills`);
    yield* answers(listed, 200);
    const names = (yield* decoded(listed, Schema.Struct({ skills: Schema.Array(Named) }))).skills;
    expect(names.map((skill) => skill.name)).toEqual(["greeting"]);
    const read = yield* api.request("GET", `${appPath(api, app)}/skills/greeting`);
    yield* answers(read, 200);
    const skill = yield* decoded(
      read,
      Schema.Struct({ content: Schema.String, files: Schema.Array(Schema.String) }),
    );
    expect(skill.content).toBe(greetingSkill);
    expect(skill.files.toSorted()).toEqual(["SKILL.md", "examples.md"]);
    const bundle = yield* api.request("GET", `${appPath(api, app)}/skill-bundle`);
    yield* answers(bundle, 200);
    const files = (yield* decoded(
      bundle,
      Schema.Struct({
        skills: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            files: Schema.Array(Schema.Struct({ path: Schema.String, content: Schema.String })),
          }),
        ),
      }),
    )).skills.flatMap((entry) => entry.files);
    expect(Object.fromEntries(files.map((file) => [file.path, file.content]))).toEqual({
      "SKILL.md": greetingSkill,
      "examples.md": greetingExamples,
    });
    const unknown = yield* api.request("GET", `${appPath(api, app)}/skills/farewell`);
    yield* answers(unknown, 404);
    expect((yield* decoded(unknown, Tagged))._tag).toBe("AppSkillNotFound");

    const atlas = yield* deployNew(api, "Atlas", appSource(version, { index: largeCatalog }));
    const page = yield* api.request(
      "GET",
      `${appPath(api, atlas.id)}/skills/atlas?file=appendix.md`,
    );
    yield* answers(page, 200);
    const appendix = yield* decoded(
      page,
      Schema.Struct({ content: Schema.String, files: Schema.Array(Schema.String) }),
    );
    expect(appendix.content).toBe("The last page 📖");
    expect(appendix.files).toHaveLength(12);
    expect(appendix.files).toContain("chapter-9.md");
  });

for (const declaration of [skills.local, skills.cloud, skills.selfHost])
  journey(declaration, ({ api }) => skillsBody(api));

const toolsPath = (api: ApiDriver, app: string) =>
  isLocal(api) ? `/v1/tools?app=${app}` : `${appPath(api, app)}/tools`;

const toolsBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const app = yield* createApp(api, "Notebook", notebookFiles(version, false));
    const before = yield* api.request("GET", toolsPath(api, app.id));
    yield* answers(before, 409);
    expect((yield* decoded(before, Tagged))._tag).toBe("AppNotDeployed");
    yield* deployLatest(api, app.id);
    const listed = yield* api.request("GET", toolsPath(api, app.id), {
      unorderedBy: { key: "name", at: "items" },
    });
    yield* answers(listed, 200);
    const items = (yield* decoded(listed, Schema.Struct({ items: Schema.Array(Named) }))).items;
    expect(items.map((tool) => tool.name).toSorted()).toEqual([
      "double",
      "list",
      "record",
      "refuse",
    ]);
  });

for (const declaration of [tools.local, tools.cloud, tools.selfHost])
  journey(declaration, ({ api }) => toolsBody(api));

const toolCallShaping = {
  ...lateRepository,
  opaqueIds: [
    {
      field: "id",
      because:
        "the person's and the token's ids are minted at random in a shape the normaliser does not recognise",
    },
  ],
};

const ToolCalls = Schema.Struct({
  items: Schema.Array(Schema.Struct({ tool: Schema.String })),
});

const mcpDouble = (hosted: HostedPerson, value: number) =>
  Effect.gen(function* () {
    if (hosted.host === undefined)
      return yield* Effect.die(new Error("this journey's person is not signed in"));
    const mcp = yield* hosted.host.mcp;
    return yield* mcp.callTool("call", {
      calls: [{ path: "tools.notebook.double", input: { value } }],
    });
  });

for (const declaration of [call.cloud, call.selfHost])
  journey(declaration, ({ api, hosted }) =>
    Effect.gen(function* () {
      const version = yield* frameworkVersion(api);
      const app = (yield* deployNew(api, "Notebook", notebookFiles(version, false))).id;
      const called = yield* api.request("POST", `${appPath(api, app)}/tools/call`, {
        body: { tool: "double", input: { value: 21 } },
      });
      yield* answers(called, 200);
      expect(called.body).toEqual({ value: 42 });
      yield* mcpDouble(hosted, 2);
      yield* hosted.callsRecorded({ id: app, name: "Notebook" }, ["succeeded", "succeeded"]);
      const listed = yield* api.request("GET", `${api.base}/tool-calls`, toolCallShaping);
      yield* answers(listed, 200);
      const tools = (yield* decoded(listed, ToolCalls)).items.map((item) => item.tool);
      expect(tools.filter((tool) => tool.endsWith("double"))).toHaveLength(2);
    }),
  );

for (const declaration of [activity.cloud, activity.selfHost])
  journey(declaration, ({ api, hosted }) =>
    Effect.gen(function* () {
      const version = yield* frameworkVersion(api);
      const app = (yield* deployNew(api, "Notebook", notebookFiles(version, false))).id;
      yield* mcpDouble(hosted, 2);
      yield* hosted.callsRecorded({ id: app, name: "Notebook" }, ["succeeded"]);
      const listed = yield* api.request("GET", `${api.base}/tool-calls`, toolCallShaping);
      yield* answers(listed, 200);
      const tools = (yield* decoded(listed, ToolCalls)).items.map((item) => item.tool);
      expect(tools.filter((tool) => tool.endsWith("double"))).toHaveLength(1);
      const missing = yield* api.request("GET", `${api.base}/tool-calls`, { credential: "none" });
      yield* answers(missing, 401);
    }),
  );

const Paused = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
});

journey(resume.local, ({ api }) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const app = (yield* deployNew(api, "Notebook", notebookFiles(version, false))).id;
    const record = (message: string) =>
      Effect.gen(function* () {
        const paused = yield* api.request("POST", "/v1/tools/call", {
          body: { app, tool: "record", input: { message } },
        });
        yield* answers(paused, 200);
        return (yield* decoded(paused, Paused)).requestId;
      });
    const accepted = yield* record("Water the plants");
    const resumed = yield* api.request("POST", "/v1/tools/resume", {
      body: { requestId: accepted, response: { action: "accept" } },
    });
    yield* answers(resumed, 200);
    expect(resumed.body).toEqual({ status: "completed", value: { saved: "Water the plants" } });
    const again = yield* api.request("POST", "/v1/tools/resume", {
      body: { requestId: accepted, response: { action: "accept" } },
    });
    expect(again.body).toMatchObject({ status: "already-consumed" });
    const declined = yield* record("Burn the notes");
    const refused = yield* api.request("POST", "/v1/tools/resume", {
      body: { requestId: declined, response: { action: "decline" } },
    });
    yield* answers(refused, 200);
    expect(refused.body).toMatchObject({ status: "denied" });
    const notes = yield* api.request("POST", "/v1/tools/call", {
      body: { app, tool: "list", input: {} },
    });
    expect(notes.body).toEqual({ status: "completed", value: [{ message: "Water the plants" }] });
  }),
);

const dataPath = (api: ApiDriver, app: string, operation: "query" | "mutate") =>
  isLocal(api) ? `/v1/app-data/${operation}` : `${appPath(api, app)}/data/${operation}`;

const dataBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const app = (yield* deployNew(api, "Counter", counterFiles(version))).id;
    const run = (operation: "query" | "mutate", name: string) =>
      api.request("POST", dataPath(api, app, operation), {
        body: { ...(isLocal(api) ? { app } : {}), name, input: {} },
      });
    const empty = yield* run("query", "count");
    yield* answers(empty, 200);
    expect(empty.body).toEqual({ total: 0 });
    const added = yield* run("mutate", "add");
    yield* answers(added, 200);
    expect(added.body).toEqual({ total: 1 });
    const counted = yield* run("query", "count");
    expect(counted.body).toEqual({ total: 1 });
    for (const operation of ["query", "mutate"] as const) {
      const unknown = yield* run(operation, "missing");
      yield* answers(unknown, 404);
      expect((yield* decoded(unknown, Tagged))._tag).toBe("AppDataNotFound");
    }
    const refused = yield* api.request("POST", dataPath(api, app, "mutate"), {
      body: { ...(isLocal(api) ? { app } : {}), name: "add", input: {} },
      credential: wrongKey,
    });
    yield* answers(refused, 401);
    const unchanged = yield* run("query", "count");
    expect(unchanged.body).toEqual({ total: 1 });
  });

for (const declaration of [data.local, data.cloud, data.selfHost])
  journey(declaration, ({ api }) => dataBody(api));

const Run = Schema.Struct({ id: Schema.String, workflow: Schema.String, status: Schema.String });
const startsLater = {
  unsettled: [
    {
      field: "status",
      because:
        "a new run is queued and starts in the background, so it reads queued or running depending on when it is asked",
    },
  ],
};

const workflowsBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const app = (yield* deployNew(api, "Notebook", notebookFiles(version, false))).id;
    const runs = `${appPath(api, app)}/workflow-runs`;
    const started = yield* api.request("POST", runs, {
      body: { workflow: "wait", input: {} },
      ...startsLater,
    });
    yield* answers(started, 200);
    const run = yield* decoded(started, Run);
    expect(run.workflow).toBe("wait");
    const listed = yield* api.request("GET", runs, startsLater);
    yield* answers(listed, 200);
    const items = (yield* decoded(listed, Schema.Struct({ items: Schema.Array(Run) }))).items;
    expect(items.map((item) => item.id)).toEqual([run.id]);
    expect(["queued", "running"]).toContain(items[0]?.status);
    const terminated = yield* api.request("POST", `${runs}/${run.id}/terminate`, { body: {} });
    yield* answers(terminated, 200);
    const read = yield* api.request("GET", `${runs}/${run.id}`);
    yield* answers(read, 200);
    expect((yield* decoded(read, Run)).status).toBe("terminated");
  });

for (const declaration of [workflows.local, workflows.cloud, workflows.selfHost])
  journey(declaration, ({ api }) => workflowsBody(api));

journey(pair.local, ({ api, web }) =>
  Effect.gen(function* () {
    const refused = yield* api.request("POST", "/auth/pair", { credential: "none" });
    yield* answers(refused, 401);
    const paired = yield* api.request("POST", "/auth/pair", {
      redacted: [{ field: "url", because: "it carries a one-time sign-in token" }],
    });
    yield* answers(paired, 200);
    const link = (yield* decoded(paired, Schema.Struct({ url: Schema.String }))).url;
    expect(link.startsWith(api.url)).toBe(true);
    yield* web.signIn(Redacted.make(link));
    yield* web.act("see the dashboard", (page) =>
      page.getByRole("heading", { level: 1, name: /^Apps/u }).waitFor(),
    );
    const tree = yield* web.checkpoint("connected");
    expect(tree).toContain("Main navigation");
  }),
);

for (const declaration of [context.cloud, context.selfHost])
  journey(declaration, ({ api, hosted }) =>
    Effect.gen(function* () {
      const read = yield* api.request("GET", "/api/context");
      yield* answers(read, 200);
      const shown = yield* decoded(
        read,
        Schema.Struct({ organization: Schema.String, slug: Schema.String, role: Schema.String }),
      );
      expect(shown).toEqual({
        organization: hosted.organization?.id,
        slug: hosted.organization?.slug,
        role: "owner",
      });
      const missing = yield* api.request("GET", "/api/context", { credential: "none" });
      yield* answers(missing, 401);
      const wrong = yield* api.request("GET", "/api/context", { credential: wrongKey });
      yield* answers(wrong, 401);
    }),
  );

journey(publish.cloud, ({ api, hosted }) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    const slug = hosted.organization?.slug ?? "missing";
    const name = `@${slug}.executor.community/greeter`;
    const app = yield* createApp(api, "Greeter", {
      "index.ts": greeterSource,
      "package.json": `${JSON.stringify({ name, description: "Greets people", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
    });
    const authoring = yield* api.request("GET", `${appPath(api, app.id)}/authoring`);
    yield* answers(authoring, 200);
    expect(authoring.body).toMatchObject({ canPublish: true });
    const commit = yield* workingCommit(api, app.id);
    const published = yield* api.request("POST", `${appPath(api, app.id)}/publication`, {
      body: { commit },
    });
    yield* answers(published, 200);
    const listed = yield* decoded(
      published,
      Schema.Struct({ name: Schema.String, commit: Schema.String }),
    );
    expect(listed.commit).toBe(commit);
    expect(listed.name.endsWith("/greeter")).toBe(true);
    const directory = yield* api.request(
      "GET",
      `${api.base}/app-publications?name=${encodeURIComponent(listed.name)}`,
    );
    yield* answers(directory, 200);
    expect(directory.text).toContain(commit);
    const mine = yield* api.request("GET", `${api.base}/app-publications/published`);
    yield* answers(mine, 200);
    expect(mine.text).toContain(listed.name);
    const removed = yield* api.request("POST", `${api.base}/app-publications/unpublish`, {
      body: { package: name },
    });
    yield* answers(removed, 200);
    const after = yield* api.request("GET", `${api.base}/app-publications/published`);
    expect(after.text).not.toContain(listed.name);
  }),
);
