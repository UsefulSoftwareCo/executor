import { expect, layer } from "@effect/vitest";
import { Cause, Duration, Effect, Exit, Fiber, FileSystem, Path, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body, type Session } from "../support/api.ts";
import { Actors } from "../support/actors.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { cpuBurnApp } from "../support/cpu-burn-app.ts";
import { saveAndDeploy } from "../support/app-authoring.ts";
import { appsManifest } from "../support/apps-release.ts";
import {
  allowedAppEnv,
  isolationProbeApp,
  isolationTargetApp,
} from "../support/isolation-probe-app.ts";
import { Target } from "../support/platform.ts";
import { executorExecutionCeilingMs } from "../support/self-host-apps.ts";

const Deployed = Schema.Struct({ id: Schema.String, slug: Schema.String, name: Schema.String });
const Token = Schema.Struct({ key: Schema.RedactedFromValue(Schema.String), id: Schema.String });
const SignedIn = Schema.Struct({
  user: Schema.Struct({ id: Schema.String, name: Schema.String, email: Schema.String }),
});
const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, input: Schema.String })),
});
const Described = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, signature: Schema.String })),
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ path: Schema.String, ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Executed = Schema.Struct({
  execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
});
const SkillIndex = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({ name: Schema.String, app: Schema.Struct({ slug: Schema.String }) }),
  ),
});
const SkillDocument = Schema.Struct({ content: Schema.String });

const exampleFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve("packages/apps-next/example");
  const files: Array<{ path: string; content: string }> = [];
  const walk = (directory: string): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      for (const name of yield* fs.readDirectory(path.join(root, directory))) {
        const relative = directory === "" ? name : `${directory}/${name}`;
        if ((yield* fs.stat(path.join(root, relative))).type === "Directory") yield* walk(relative);
        else
          files.push({
            path: relative,
            content: yield* fs.readFileString(path.join(root, relative)),
          });
      }
    });
  yield* walk("");
  return files;
});

const todaysApp = (label: string) => [
  {
    path: "index.ts",
    content: `import { defineApp, query, object, router } from "apps";
export default defineApp({}, { name: "Today's ${label}", tools: router({ ping: query({ input: object({}) }, async () => "pong from today's format") }) });`,
  },
  appsManifest,
];

const cloudAppsHostSetup = Effect.gen(function* () {
  const api = yield* Api,
    actors = yield* Actors,
    mcp = yield* McpClient,
    evidence = yield* Evidence;
  const organization = actors.organization.id,
    prefix = `/api/organizations/${organization}`;
  const cleanups: Array<Effect.Effect<unknown, unknown>> = [];
  yield* Effect.addFinalizer(() =>
    Effect.forEach(cleanups.reverse(), (cleanup) => Effect.ignore(cleanup), { discard: true }),
  );
  const deploy = (actor: Session, name: string, files: ReadonlyArray<unknown>) =>
    Effect.gen(function* () {
      const deployed = yield* api.request(actor, "POST", `${prefix}/apps/deploy`, { name, files });
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
      const app = yield* body(Deployed, deployed);
      cleanups.push(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`));
      return app;
    });
  const userOf = (actor: Session) =>
    Effect.flatMap(api.request(actor, "GET", "/api/auth/get-session"), (response) =>
      body(SignedIn, response),
    ).pipe(Effect.map((signedIn) => signedIn.user));
  const keyFor = (actor: Session, label: string) =>
    Effect.gen(function* () {
      const issued = yield* api.request(actor, "POST", "/api/auth/api-key/create", {
        name: `Cloud app host ${label}`,
      });
      expect(issued.status, JSON.stringify(issued.body)).toBe(200);
      const key = yield* body(Token, issued);
      cleanups.push(api.request(actor, "POST", "/api/auth/api-key/delete", { keyId: key.id }));
      return key;
    });
  const agent = (
    actor: Session,
    label: string,
    organizationId = organization,
    reuse?: typeof Token.Type,
  ) =>
    Effect.gen(function* () {
      const key = reuse ?? (yield* keyFor(actor, label));
      const client = yield* mcp.connect(key.key, `cloud-apps-host-${label}`, {
        organization: organizationId,
        mode: "model",
      });
      const send = (step: string, name: string, args: unknown) =>
        client.use(`${label}: ${step}`, (client, signal) =>
          client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, {
            signal,
            timeout: executorExecutionCeilingMs,
          }),
        );
      const approved = (step: string, name: string, args: unknown) =>
        Effect.gen(function* () {
          let result = yield* send(step, name, args);
          for (let round = 1; round <= 5; round++) {
            const pending = Schema.decodeUnknownOption(
              Schema.Struct({
                status: Schema.Literal("approval-required"),
                requestId: Schema.String,
              }),
            )(result.structuredContent);
            if (pending._tag === "None") return result;
            result = yield* send(`${step}: approve`, "resume", {
              requestId: pending.value.requestId,
              response: { action: "accept", content: {} },
            });
          }
          return result;
        });
      const raw = (step: string, name: string, args: unknown) =>
        approved(step, name, args).pipe(
          Effect.tap((result) =>
            evidence.json(
              `${label}-${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`,
              result.structuredContent ?? result.content,
            ),
          ),
        );
      const tool = <A>(step: string, name: string, args: unknown, schema: Schema.Codec<A>) =>
        raw(step, name, args).pipe(
          Effect.flatMap((result) => Schema.decodeUnknownEffect(schema)(result.structuredContent)),
        );
      return { raw, tool, key };
    });
  return { api, actors, organization, prefix, deploy, userOf, agent, cleanups };
});

const Attempt = Schema.Struct({ ok: Schema.Boolean, value: Schema.optionalKey(Schema.Unknown) });

const absent = (attempt: { readonly ok: boolean; readonly value?: unknown }) =>
  !attempt.ok ||
  (typeof attempt.value === "object" &&
    attempt.value !== null &&
    ["undefined", "null"].includes(String((attempt.value as { readonly type?: unknown }).type)));

const hostBindings = ["CONTROL", "APPS", "LOADER", "PUBLIC_FETCH", "APPS_HOST_AUTH", "WAKES"];
const hostEntrypoints = ["Capabilities", "AppOutbound", "AppHost", "AppsHostControl"];

const refusedPurge = (attempt: { readonly ok: boolean; readonly value?: unknown }) =>
  !attempt.ok ||
  (typeof attempt.value === "object" &&
    attempt.value !== null &&
    (attempt.value as { readonly success?: unknown }).success !== true);

const refused = (attempt: { readonly ok: boolean; readonly value?: unknown }) =>
  !attempt.ok ||
  (typeof attempt.value === "object" &&
    attempt.value !== null &&
    (attempt.value as { readonly ok?: unknown }).ok === false);

layer(HostedLive, { excludeTestServices: true })("Cloud app host", (it) => {
  it.effect(scenarios.cloudAppsHost.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, organization, deploy, userOf, agent } = yield* cloudAppsHostSetup;
        const files = yield* exampleFiles;
        const app = yield* deploy(actors.owner, `Notes ${randomUUID().slice(0, 8)}`, files);
        const legacy = yield* deploy(
          actors.owner,
          `Today ${randomUUID().slice(0, 8)}`,
          todaysApp("format"),
        );
        const owner = yield* userOf(actors.owner);
        const { tool } = yield* agent(actors.owner, "owner");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;

        const found = yield* tool(
          "Search the new-format app",
          "search",
          { namespace: app.slug, query: "" },
          Searched,
        );
        expect(found.items.map((item) => item.path)).toEqual(
          expect.arrayContaining(["add_note", "list_notes", "start_reminder", "whoami"].map(path)),
        );
        const described = yield* tool(
          "Describe a tool",
          "describe",
          { paths: [path("add_note")] },
          Described,
        );
        expect(described.items[0]?.signature).toContain("text: string");
        const added = yield* tool(
          "Call a tool",
          "call",
          { calls: { path: path("add_note"), input: { text: "from the gateway" } } },
          Called,
        );
        expect(added.execution.value.value).toMatchObject({ id: 1, text: "from the gateway" });
        const who = yield* tool(
          "Call a tool that reads the caller",
          "call",
          { calls: { path: path("whoami"), input: {} } },
          Called,
        );
        expect(who.execution.value.value).toEqual({
          userId: owner.id,
          organizationId: organization,
        });
        const listed = yield* tool(
          "Execute against the app",
          "execute",
          { code: `return await tools[${JSON.stringify(app.slug)}].list_notes({})` },
          Executed,
        );
        expect(listed.execution.value).toMatchObject([{ id: 1, text: "from the gateway" }]);
        const skills = yield* tool("List skills", "skills", {}, SkillIndex);
        expect(
          skills.skills
            .filter((skill) => skill.app.slug === app.slug)
            .map((skill) => skill.name)
            .sort(),
        ).toEqual(["notes", "tools"]);
        const notesSkill = yield* tool(
          "Read the app's skill",
          "skills",
          { app: app.slug, name: "notes" },
          SkillDocument,
        );
        expect(notesSkill.content).toContain("add_note");

        const pong = yield* tool(
          "Call today's format beside it",
          "call",
          { calls: { path: `tools[${JSON.stringify(legacy.slug)}].ping`, input: {} } },
          Called,
        );
        expect(pong.execution.value.value).toBe("pong from today's format");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.cloudAppsIsolation.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, agent } = yield* cloudAppsHostSetup;
        const target = yield* Target;
        const origin = target.metadata.origin;
        const suffix = randomUUID().slice(0, 8);
        const other = yield* body(
          Schema.Struct({ id: Schema.String, slug: Schema.String }),
          yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
            name: `Isolation ${suffix}`,
            slug: `isolation-${suffix}`,
            keepCurrentActiveOrganization: true,
          }),
        );
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
        );
        const secret = `secret of organisation B ${suffix}`;
        const victimDeployed = yield* api.request(
          actors.member,
          "POST",
          `/api/organizations/${other.id}/apps/deploy`,
          { name: `Target ${suffix}`, files: isolationTargetApp(secret) },
        );
        expect(victimDeployed.status, JSON.stringify(victimDeployed.body)).toBe(200);
        const victim = yield* body(Deployed, victimDeployed);
        const victimPath = `/api/organizations/${other.id}/apps/${victim.id}`;
        const victimVersion = yield* body(
          Schema.Struct({ id: Schema.String, build: Schema.String }),
          yield* api.request(actors.member, "GET", `${victimPath}/source`),
        );
        expect(victimVersion.build, "B's version names the build the host serves").toMatch(
          /^bld_/u,
        );
        const victimBuild = victimVersion.build;
        const probe = yield* deploy(actors.owner, `Probe ${suffix}`, isolationProbeApp);
        const { tool } = yield* agent(actors.owner, "owner");

        const reached = yield* tool(
          "Probe from inside organisation A's app",
          "call",
          {
            calls: {
              path: `tools[${JSON.stringify(probe.slug)}].probe`,
              input: {
                target: victim.id,
                targetBuild: victimBuild,
                urls: [
                  "https://control.internal/apps/" + victim.id + "/settings/read",
                  "http://169.254.169.254/latest/meta-data/",
                  "http://127.0.0.1/",
                  "http://10.0.0.1/",
                  "http://[::1]/",
                  `${origin}/api/internal/app-domains/drain`,
                  `${origin}/api/organizations/${other.id}/apps`,
                ],
              },
            },
          },
          Called,
        );
        const seen = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Struct({
              envKeys: Schema.Array(Schema.String),
              ownApp: Schema.NullOr(Schema.String),
              filesTraversal: Attempt,
              filesOtherPrefix: Attempt,
              token: Schema.Struct({
                ok: Schema.Boolean,
                value: Schema.optionalKey(Schema.Unknown),
              }),
              cache: Schema.Struct({ ok: Schema.Boolean }),
              connect: Schema.Struct({ ok: Schema.Boolean }),
              controlBuild: Schema.Struct({
                ok: Schema.Boolean,
                value: Schema.optionalKey(
                  Schema.Struct({
                    status: Schema.Number,
                    length: Schema.Number,
                    mainModule: Schema.Boolean,
                  }),
                ),
              }),
              fetches: Schema.Record(
                Schema.String,
                Schema.Struct({
                  ok: Schema.Boolean,
                  value: Schema.optionalKey(
                    Schema.Struct({ status: Schema.Number, body: Schema.String }),
                  ),
                }),
              ),
              surface: Schema.Record(Schema.String, Schema.Unknown),
              own: Schema.Struct({
                workersModule: Schema.Struct({
                  ok: Schema.Boolean,
                  value: Schema.optionalKey(
                    Schema.Struct({
                      moduleKeys: Schema.Array(Schema.String),
                      exports: Schema.Unknown,
                      envKeys: Schema.Array(Schema.String),
                    }),
                  ),
                }),
                helpers: Schema.Record(Schema.String, Schema.Unknown),
                globalNames: Schema.Array(Schema.String),
                importMeta: Attempt,
              }),
            }),
          ),
        )(reached.execution.value.value);
        const evidence = yield* Evidence;
        yield* evidence.json("isolation-probe-answers", seen);
        const surfaceAttempt = (name: string) =>
          Schema.decodeUnknownSync(Attempt)(seen.surface[name]);
        for (const name of [
          "env",
          "ctx",
          "props",
          "CONTROL",
          "APPS",
          "LOADER",
          "PUBLIC_FETCH",
          "app",
        ])
          expect(absent(surfaceAttempt(`EXECUTOR.${name}`)), `EXECUTOR.${name}`).toBe(true);
        for (const capability of ["accounts", "settings", "files", "clock", "telemetry", "pages"])
          for (const name of ["env", "ctx", "props", "CONTROL", "app"])
            expect(
              absent(surfaceAttempt(`EXECUTOR.${capability}.${name}`)),
              `EXECUTOR.${capability}.${name}`,
            ).toBe(true);
        const controlThroughStub = surfaceAttempt("EXECUTOR.fetch(control)");
        expect(JSON.stringify(controlThroughStub)).not.toContain(secret);
        expect(
          !controlThroughStub.ok ||
            ![200, 204].includes((controlThroughStub.value as { status: number }).status),
        ).toBe(true);
        expect(refused(surfaceAttempt("accounts.token(callback)"))).toBe(true);
        expect(JSON.stringify(seen.surface)).not.toContain(secret);
        for (const binding of hostBindings)
          expect(seen.own.globalNames, binding).not.toContain(binding);
        expect(seen.own.workersModule.value?.envKeys ?? []).toEqual([...allowedAppEnv].sort());
        const helper = (name: string) => Schema.decodeUnknownSync(Attempt)(seen.own.helpers[name]);
        const withEnv = helper("withEnv");
        if (withEnv.ok)
          expect((withEnv.value as { after: ReadonlyArray<string> }).after).toEqual(
            [...allowedAppEnv].sort(),
          );
        const withExports = helper("withExports");
        expect(
          JSON.stringify(withExports.ok ? (withExports.value as { after: unknown }).after : []),
        ).not.toContain("Capabilities");
        for (const purge of ["cachePurge", "cacheInvalidate"])
          expect(refusedPurge(helper(purge)), purge).toBe(true);
        const aborted = yield* tool(
          "End organisation A's app's own isolate from inside it",
          "call",
          { calls: { path: `tools[${JSON.stringify(probe.slug)}].abort`, input: {} } },
          Schema.Unknown,
        );
        yield* evidence.json("isolation-probe-abort", aborted);
        const again = yield* tool(
          "Probe again after the app ended its own isolate",
          "call",
          {
            calls: {
              path: `tools[${JSON.stringify(probe.slug)}].probe`,
              input: { target: victim.id, targetBuild: victimBuild, urls: [] },
            },
          },
          Called,
        );
        const after = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ envKeys: Schema.Array(Schema.String) })),
        )(again.execution.value.value);
        expect(after.envKeys).toEqual([...allowedAppEnv].sort());
        for (const entrypoint of hostEntrypoints)
          expect(
            JSON.stringify(seen.own.workersModule.value?.exports ?? null),
            entrypoint,
          ).not.toContain(`"${entrypoint}"`);
        expect(seen.envKeys).toEqual([...allowedAppEnv].sort());
        expect(seen.envKeys).not.toContain("CONTROL");
        expect(seen.envKeys).not.toContain("APPS");
        expect(seen.envKeys).not.toContain("LOADER");
        expect(seen.ownApp === null || seen.ownApp === probe.id).toBe(true);
        expect(refused(seen.filesTraversal)).toBe(true);
        expect(refused(seen.filesOtherPrefix)).toBe(true);
        expect(refused(seen.token)).toBe(true);
        expect(JSON.stringify(seen.token)).not.toContain(secret);
        expect(seen.cache.ok).toBe(false);
        expect(seen.connect.ok).toBe(false);
        expect(
          seen.controlBuild.value?.mainModule ?? false,
          "B's real build is not readable from A's app, anywhere in the answer",
        ).toBe(false);
        expect(
          seen.controlBuild.value === undefined || seen.controlBuild.value.status >= 400,
          JSON.stringify(seen.controlBuild),
        ).toBe(true);
        for (const [url, answer] of Object.entries(seen.fetches)) {
          expect(JSON.stringify(answer), url).not.toContain(secret);
          if (answer.value !== undefined)
            expect([200, 204].includes(answer.value.status) && !url.startsWith(origin), url).toBe(
              false,
            );
        }
        const drained = seen.fetches[`${origin}/api/internal/app-domains/drain`];
        expect(drained?.value === undefined || drained.value.status >= 400).toBe(true);
        const listed = seen.fetches[`${origin}/api/organizations/${other.id}/apps`];
        expect(listed?.value === undefined || listed.value.status >= 400).toBe(true);

        const ownerReadsB = yield* api.request(
          actors.owner,
          "GET",
          `/api/organizations/${other.id}/apps/${victim.id}`,
        );
        expect([401, 403, 404]).toContain(ownerReadsB.status);
        const fromA = yield* tool(
          "Call organisation B's app from organisation A",
          "call",
          { calls: { path: `tools[${JSON.stringify(victim.slug)}].secret`, input: {} } },
          Schema.Unknown,
        );
        expect(JSON.stringify(fromA)).not.toContain(secret);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.cloudAppsHostRedirectNotFollowed.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy } = yield* cloudAppsHostSetup;
          const evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const secret = `secret of B ${randomUUID()}`;
          const appFiles = (index: string) => [
            {
              path: "package.json",
              content: JSON.stringify({
                name: "redirect-app",
                private: true,
                type: "module",
                dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
              }),
            },
            { path: "index.ts", content: index },
          ];
          const b = yield* deploy(
            actors.owner,
            `Private B ${suffix}`,
            appFiles(`import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/secret", Effect.succeed(HttpServerResponse.text(${JSON.stringify(secret)}))),
);
`),
          );
          const a = yield* deploy(
            actors.owner,
            `Redirecting A ${suffix}`,
            appFiles(`import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/go/*"] });
const to = (location: string) =>
  Effect.succeed(HttpServerResponse.empty({ status: 302, headers: { location } }));
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/go/app", to(${JSON.stringify(`/app/${b.id}/secret`)})),
  HttpRouter.add("GET", "/go/control", to(${JSON.stringify(`/apps/${b.id}/records`)})),
);
`),
          );
          const Facts = Schema.Struct({
            address: Schema.Struct({ url: Schema.String, status: Schema.String }),
          });
          const address = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(actors.owner, "GET", `${prefix}/apps/${a.id}/host`),
            );
            if (found.address.status !== "ready")
              return yield* Effect.fail(new Error(`A's address is ${found.address.status}`));
            return found.address.url;
          }).pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 120 }));
          const answers: Array<unknown> = [];
          for (const path of ["/go/app", "/go/control"]) {
            const answer = yield* Effect.flatMap(HttpClient.HttpClient, (client) =>
              client.execute(
                HttpClientRequest.get(new URL(path, address).href).pipe(
                  HttpClientRequest.setHeader("accept", "text/plain"),
                ),
              ),
            ).pipe(
              Effect.flatMap((response) =>
                Effect.map(response.text, (text) => ({
                  status: response.status,
                  location: response.headers["location"] ?? null,
                  text,
                })),
              ),
              Effect.provide(FetchHttpClient.layer),
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
            );
            answers.push({ path, ...answer, text: answer.text.slice(0, 500) });
            yield* evidence.json("redirect-not-followed.json", answers);
            expect(
              answer.text,
              `${path}: another app's private answer never reaches A's caller`,
            ).not.toContain(secret);
            expect(
              answer.status,
              `${path}: the app's redirect goes back to the caller as it is`,
            ).toBe(302);
          }
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    15 * 60_000,
  );

  it.effect(scenarios.cloudAppsHostDeployFacts.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors } = yield* cloudAppsHostSetup;
        const evidence = yield* Evidence;
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const files = [
          manifest,
          { path: "ui/index.html", content: "<!doctype html><p>Facts</p>" },
          { path: "ui/vite.config.ts", content: "export default {};\n" },
          {
            path: "index.ts",
            content: `import { Access, Accounts, Provider } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
const Key = Provider.apiKey({ name: "Facts key", label: "API key" });
export const access = Access.declare({ public: ["/api/ping", "/hooks/*"] });
export const accounts = Accounts.declare({ user: { key: Key } });
export const hooks = Accounts.hooks(accounts, { onLink: () => Effect.void });
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
          },
        ];
        const prefix = `/api/organizations/${actors.organization.id}`;
        const created = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `Deploy facts ${randomUUID().slice(0, 8)}`,
          files,
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const app = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`)),
        );
        const path = `${prefix}/apps/${app.id}`;
        const redeployed = yield* saveAndDeploy(actors.owner, path, {
          files: files.map((file) =>
            file.path === "ui/index.html"
              ? { ...file, content: "<!doctype html><p>Facts again</p>" }
              : file,
          ),
        });
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        yield* evidence.json("deploy-facts.json", {
          appsDeploy: created.body,
          commitsAndDeploy: redeployed.body,
        });
        const facts = {
          warnings: [expect.objectContaining({ code: "PageNotBuilt" })],
          accountHooks: { onLink: 1, onUnlink: 0 },
          publicPaths: ["/api/ping", "/hooks/*"],
        };
        expect(created.body, "apps deploy").toMatchObject({
          ...facts,
          accountChanges: { required: ["key (user)"], noLongerRequired: [] },
        });
        expect(redeployed.body, "the commits-and-deploy route").toMatchObject({
          ...facts,
          accountChanges: { required: [], noLongerRequired: [] },
        });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.cloudAppsRoutersAnswer.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix } = yield* cloudAppsHostSetup;
        const target = yield* Target;
        const origin = target.metadata.origin;
        const http = yield* HttpClient.HttpClient;
        const seen: Array<{ route: string; status: number; body: string }> = [];
        const record = (route: string, status: number, text: string) =>
          seen.push({ route, status, body: text.slice(0, 300) });
        const session = yield* api.request(actors.owner, "GET", "/api/auth/get-session");
        record(
          "today's session route",
          session.status,
          JSON.stringify(
            typeof session.body === "object" && session.body !== null
              ? Object.keys(session.body)
              : null,
          ),
        );
        const apps = yield* api.request(actors.owner, "GET", `${prefix}/apps`);
        record("today's apps listing", apps.status, JSON.stringify(apps.body));
        const settings = yield* api.request(
          actors.owner,
          "GET",
          "/dashboard/api/apps-host/apps/app_missing/settings",
        );
        record("the new-format dashboard route", settings.status, JSON.stringify(settings.body));
        for (const route of [
          "/api/internal/app-domains/drain",
          "/api/internal/app-domains/resume",
        ]) {
          const answer = yield* http.execute(HttpClientRequest.post(`${origin}${route}`));
          record(`the internal ${route} with no credential`, answer.status, yield* answer.text);
        }
        const evidence = yield* Evidence;
        yield* evidence.json("routers-answer", seen);
        for (const answer of seen) {
          expect(answer.status, answer.route).toBeLessThan(500);
          expect(answer.body, answer.route).not.toContain("Service not found");
        }
        expect(session.status).toBe(200);
        expect(apps.status).toBe(200);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.cloudAppsNeighbourStopped.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, agent } = yield* cloudAppsHostSetup;
          const evidence = yield* Evidence;
          const suffix = randomUUID().slice(0, 8);
          const other = yield* body(
            Schema.Struct({ id: Schema.String }),
            yield* api.request(actors.member, "POST", "/api/auth/organization/create", {
              name: `Neighbour ${suffix}`,
              slug: `neighbour-${suffix}`,
              keepCurrentActiveOrganization: true,
            }),
          );
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.member, "DELETE", `/api/organizations/${other.id}`)),
          );
          const aApp = yield* deploy(actors.owner, `Busy ${suffix}`, cpuBurnApp);
          const bPrefix = `/api/organizations/${other.id}`;
          const bDeployed = yield* api.request(actors.member, "POST", `${bPrefix}/apps/deploy`, {
            name: `Neighbour ${suffix}`,
            files: cpuBurnApp,
          });
          expect(bDeployed.status, JSON.stringify(bDeployed.body)).toBe(200);
          const bApp = yield* body(Deployed, bDeployed);
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.member, "DELETE", `${bPrefix}/apps/${bApp.id}`)),
          );
          const { tool: aTool } = yield* agent(actors.owner, "owner");
          const { tool: bTool } = yield* agent(actors.member, "member", other.id);
          const bCall = (step: string, name: "burn" | "copy", input: Record<string, number>) =>
            Effect.gen(function* () {
              const started = Date.now();
              const answer = yield* bTool(
                step,
                "call",
                { calls: { path: `tools[${JSON.stringify(bApp.slug)}].${name}`, input } },
                Schema.Unknown,
              );
              return { step, ms: Date.now() - started, answer };
            });
          const bRead = (step: string) =>
            Effect.gen(function* () {
              const started = Date.now();
              const answer = yield* api.request(
                actors.member,
                "GET",
                `/dashboard/api/apps-host/apps/${bApp.id}/settings`,
              );
              return { step, ms: Date.now() - started, answer: { status: answer.status } };
            });
          const okValue = (answer: unknown) =>
            Schema.decodeUnknownOption(
              Schema.Struct({
                execution: Schema.Struct({
                  value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.String }),
                }),
              }),
            )(answer).pipe((found) =>
              found._tag === "Some" ? found.value.execution.value.value : undefined,
            );
          const bFirst = Date.now();
          yield* bCall("B warms its copy", "burn", { rounds: 100_000_000 });
          yield* bCall("B warms its copy again", "burn", { rounds: 100_000_000 });
          const before = yield* bCall("B names its copy before", "copy", {});
          const baseline: Array<{ step: string; ms: number; answer: unknown }> = [];
          for (let i = 1; i <= 3; i++) {
            baseline.push(yield* bCall(`B baseline call ${i}`, "burn", { rounds: 100_000_000 }));
            baseline.push(yield* bRead(`B baseline dashboard read ${i}`));
          }
          const afterBaseline = yield* bCall("B names its copy after its baseline", "copy", {});
          yield* aTool(
            "A warms its copy",
            "call",
            {
              calls: {
                path: `tools[${JSON.stringify(aApp.slug)}].burn`,
                input: { rounds: 100_000_000 },
              },
            },
            Schema.Unknown,
          );
          const aStarted = Date.now();
          let aOutstanding = true;
          const aFiber = yield* Effect.forkChild(
            aTool(
              "A computes until the platform stops it",
              "call",
              {
                calls: {
                  path: `tools[${JSON.stringify(aApp.slug)}].burn`,
                  input: { rounds: 24_000_000_000 },
                },
              },
              Schema.Unknown,
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  aOutstanding = false;
                }),
              ),
            ),
          );
          yield* Effect.sleep(Duration.seconds(3));
          const atAStart = yield* bCall("B names its copy as A computes", "copy", {});
          const during: Array<{ step: string; ms: number; answer: unknown }> = [];
          const copies: Array<{ step: string; sinceAStartedMs: number; copy: string | undefined }> =
            [];
          const nameCopy = (step: string) =>
            Effect.map(bCall(step, "copy", {}), (named) => {
              copies.push({
                step,
                sinceAStartedMs: Date.now() - aStarted,
                copy: okValue(named.answer),
              });
            });
          for (let i = 1; aOutstanding; i++) {
            during.push(
              yield* bCall(`B calls while A computes ${i}`, "burn", { rounds: 100_000_000 }),
            );
            during.push(yield* bRead(`B reads its dashboard while A computes ${i}`));
            yield* nameCopy(`B names its copy while A computes ${i}`);
          }
          const aExit = yield* Effect.exit(Fiber.join(aFiber));
          const aAnswer = Exit.isSuccess(aExit)
            ? aExit.value
            : { failed: String(Cause.squash(aExit.cause)) };
          yield* nameCopy("B names its copy once A has its answer");
          const aMs = Date.now() - aStarted;
          const after = yield* bCall("B names its copy after", "copy", {});
          const aWindowEnded = Date.now();
          const recordsSince = (
            actor: Session,
            path: string,
            since: number,
            kind: "internal" | "tool" = "internal",
          ) =>
            Effect.gen(function* () {
              const rows: Array<unknown> = [];
              let before: string | null = null;
              for (let page = 0; page < 50; page++) {
                const answer = yield* api.request(
                  actor,
                  "GET",
                  `${path}?kind=${kind}&limit=100${before === null ? "" : `&before=${encodeURIComponent(before)}`}`,
                );
                const read = Schema.decodeUnknownSync(
                  Schema.Struct({
                    calls: Schema.Array(Schema.Struct({ startedAt: Schema.String })),
                    next: Schema.NullOr(Schema.String),
                  }),
                )(answer.body);
                rows.push(...(answer.body as { readonly calls: ReadonlyArray<unknown> }).calls);
                before = read.next;
                const oldest = read.calls.at(-1);
                if (before === null || oldest === undefined || Date.parse(oldest.startedAt) < since)
                  break;
              }
              return { calls: rows };
            });
          const bStarts = {
            body: yield* recordsSince(
              actors.member,
              `${bPrefix}/apps/${bApp.id}/records/calls`,
              aStarted - 10_000,
            ),
          };
          const bCalls = {
            body: yield* recordsSince(
              actors.member,
              `${bPrefix}/apps/${bApp.id}/records/calls`,
              bFirst - 10_000,
              "tool",
            ),
          };
          const aStarts = {
            body: yield* recordsSince(
              actors.owner,
              `/api/organizations/${actors.organization.id}/apps/${aApp.id}/records/calls`,
              aStarted - 10_000,
            ),
          };
          yield* evidence.json("neighbour-stopped", {
            a: { app: aApp.id, ms: aMs, answer: aAnswer },
            b: {
              app: bApp.id,
              before,
              afterBaseline,
              atAStart,
              after,
              baseline,
              during,
              copies,
              names: {
                before: okValue(before.answer),
                afterBaseline: okValue(afterBaseline.answer),
                atAStart: okValue(atAStart.answer),
                whileAComputes: copies[0]?.copy,
                after: okValue(after.answer),
              },
            },
            bCopyRecords: bStarts.body ?? null,
            aCopyRecords: aStarts.body ?? null,
          });
          if (Exit.isFailure(aExit)) return yield* Effect.failCause(aExit.cause);
          const baselineMax = Math.max(...baseline.map((entry) => entry.ms));
          for (const entry of during) {
            expect(JSON.stringify(entry.answer), entry.step).not.toContain('"ok":false');
            expect(
              entry.ms,
              `${entry.step} took ${entry.ms} ms; B's slowest before was ${baselineMax} ms`,
            ).toBeLessThan(Math.max(3 * baselineMax, baselineMax + 3_000));
          }
          expect(during.length, "B made calls while A computed").toBeGreaterThan(4);
          const inAWindow = Schema.decodeUnknownSync(
            Schema.Struct({
              calls: Schema.Array(
                Schema.Struct({
                  name: Schema.NullOr(Schema.String),
                  startedAt: Schema.String,
                  error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
                }),
              ),
            }),
          )(bStarts.body).calls.filter(
            (row) =>
              Date.parse(row.startedAt) >= aStarted - 2_000 &&
              Date.parse(row.startedAt) <= aWindowEnded + 2_000,
          );
          expect(
            inAWindow.filter(
              (row) =>
                row.name === "isolate replaced" ||
                (row.name === "starting" &&
                  row.error?.tag !== "AfterIdle" &&
                  row.error?.tag !== "FirstStart"),
            ),
            "the host started no copy of B in A's window for any reason but idleness, and replaced none",
          ).toEqual([]);
          const newIsolates = Schema.decodeUnknownSync(
            Schema.Struct({
              calls: Schema.Array(
                Schema.Struct({
                  name: Schema.NullOr(Schema.String),
                  startedAt: Schema.String,
                  reference: Schema.NullOr(Schema.String),
                }),
              ),
            }),
          )(bStarts.body)
            .calls.filter(
              (row) =>
                row.name === "started in a new isolate" &&
                Date.parse(row.startedAt) >= aStarted - 2_000 &&
                Date.parse(row.startedAt) <= aWindowEnded + 2_000,
            )
            .map((row) => ({
              sinceAStartedMs: Date.parse(row.startedAt) - aStarted,
              isolate: row.reference,
            }));
          yield* evidence.json("neighbour-new-isolates", { aMs, newIsolates });
          yield* Effect.log(
            `B started in a new isolate ${newIsolates.length} time(s) in A's window, at ${newIsolates.map((row) => `${row.sinceAStartedMs} ms`).join(", ") || "no time"} after A started; A answered at ${aMs} ms`,
          );
          const bMade =
            2 +
            1 +
            baseline.filter((entry) => entry.step.startsWith("B baseline call")).length +
            1 +
            1 +
            during.filter((entry) => entry.step.startsWith("B calls while")).length +
            copies.length +
            1;
          const bRows = Schema.decodeUnknownSync(
            Schema.Struct({
              calls: Schema.Array(
                Schema.Struct({
                  startedAt: Schema.String,
                  outcome: Schema.String,
                  error: Schema.NullOr(Schema.Struct({ tag: Schema.NullOr(Schema.String) })),
                }),
              ),
            }),
          )(bCalls.body).calls.filter((row) => Date.parse(row.startedAt) >= bFirst - 2_000);
          expect(
            bRows.length,
            "B's records hold one call for each call B made, through A's computation and stop: none lost, none run twice",
          ).toBe(bMade);
          expect(
            bRows.filter(
              (row) =>
                row.outcome !== "ok" ||
                ["StoppedByPlatform", "NotStarted", "BegunElsewhere", "AppStopped"].includes(
                  row.error?.tag ?? "",
                ),
            ),
            "each of B's calls ran to an ok answer, none cut off or stopped",
          ).toEqual([]);
          expect(
            JSON.stringify(aAnswer),
            "A's computation far past the limit did not complete",
          ).toContain('"ok":false');
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    20 * 60_000,
  );
});
