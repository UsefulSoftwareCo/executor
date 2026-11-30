import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { appsManifest } from "../support/apps-release.ts";
import { Workspace, Committed } from "../support/app-authoring.ts";
import { Browser } from "../support/browser.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { App } from "../support/contracts.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";

const source = `import { defineApp, object, string, query, router } from "apps";
export default defineApp({}, {
  tools: router({ answer: query({ input: object({}), output: string() }, async () => "today") }),
});`;

const masked = (text: string) =>
  text
    .replace(/app_[0-9a-f-]{36}/gu, "app_*")
    .replace(/code_[0-9a-f-]{36}/gu, "code_*")
    .replace(
      /ver_[0-9a-f-]{36}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu,
      "*",
    )
    .replace(/\b[0-9a-f]{40}\b/gu, "<sha>")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/gu, "<time>")
    .replace(/"(createdAt|updatedAt|deployedAt|activatedAt|timestamp)":\d+/gu, '"$1":0');

const baseStatements = [
  'SELECT "deployment"."requirements" AS "deployment:requirements","deployment"."id" AS "deployment:id","executor_apps"."deploy_sequence" AS "deploySequence","executor_apps"."activated_sequence" AS "activatedSequence","executor_apps"."id" AS "id","executor_apps"."code" AS "code","executor_apps"."repository" AS "repository","executor_apps"."owner" AS "owner","executor_apps"."name" AS "name","executor_apps"."active_deployment" AS "activeDeployment","executor_apps"."copied_from" AS "copiedFrom","executor_apps"."created_at" AS "createdAt","executor_apps"."slug" AS "slug" FROM "executor_apps" LEFT JOIN "executor_deployments" AS "deployment" ON ("executor_apps"."active_deployment" = "deployment"."id" AND "executor_apps"."code" = "deployment"."code") WHERE ("executor_apps"."id" = $1 AND "executor_apps"."owner" = $2) LIMIT 1',
  'SELECT "executor_apps"."deploy_sequence" AS "deploySequence","executor_apps"."activated_sequence" AS "activatedSequence","executor_apps"."id" AS "id","executor_apps"."code" AS "code","executor_apps"."repository" AS "repository","executor_apps"."owner" AS "owner","executor_apps"."name" AS "name","executor_apps"."active_deployment" AS "activeDeployment","executor_apps"."copied_from" AS "copiedFrom","executor_apps"."created_at" AS "createdAt","executor_apps"."slug" AS "slug" FROM "executor_apps" WHERE ("executor_apps"."id" = $1 AND "executor_apps"."owner" = $2) LIMIT 1',
  'SELECT "executor_deployments"."id" AS "id","executor_deployments"."code" AS "code","executor_deployments"."owner" AS "owner","executor_deployments"."build" AS "build","executor_deployments"."requirements" AS "requirements","executor_deployments"."created_at" AS "createdAt","executor_deployments"."source_commit" AS "sourceCommit","executor_deployments"."file_count" AS "fileCount" FROM "executor_deployments" WHERE ("executor_deployments"."id" = $1 AND "executor_deployments"."code" = $2 AND "executor_deployments"."owner" = $3) LIMIT 1',
  'select m.id, m.role, p.id as app, p.creator_id as creator, p.audience, p.revision, case when p.id is null then null else array(select g.group_id from hosted_app_groups g where g.app_id = p.id order by g.group_id) end as groups, exists(select 1 from hosted_app_groups g join hosted_group_members gm on gm.group_id = g.group_id where g.app_id = p.id and gm.member_id = m.id) as granted from member m left join hosted_app_access p on "p"."id" IN ($1) and p.organization_id = m."organizationId" where m."organizationId" = $2 and m."userId" = $3',
];

layer(HostedLive, { excludeTestServices: true })("Today's apps' page and Git source", (it) => {
  it.effect(scenarios.selfHostAppsTodayPageRequests.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          browser = yield* Browser,
          telemetry = yield* Telemetry;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const name = `Today page ${randomUUID().slice(0, 8)}`;
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name,
          files: [{ path: "index.ts", content: source }, appsManifest],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(App, deployed);
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`)),
        );
        const requested: Array<string> = [];
        const traces = new Set<string>();
        const traceOf = (traceparent: string | undefined) => {
          const trace = traceparent?.split("-")[1];
          if (trace !== undefined && trace !== "") traces.add(trace);
        };
        yield* browser.login(actors.owner);
        yield* browser.use("Record the page's API requests", (page) => {
          page.on("request", (request) => {
            const url = new URL(request.url());
            if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/dashboard/api/"))
              return;
            requested.push(`${request.method()} ${masked(url.pathname)}`);
            traceOf(request.headers()["traceparent"]);
            if (url.pathname.endsWith("/dashboard/batch")) {
              const reads =
                (
                  JSON.parse(request.postData() ?? "{}") as {
                    readonly reads?: ReadonlyArray<{
                      readonly group: string;
                      readonly endpoint: string;
                      readonly traceparent?: string;
                    }>;
                  }
                ).reads ?? [];
              reads.forEach((read) => traceOf(read.traceparent));
              requested.push(
                `BATCH ${reads
                  .map((read) => `${read.group}.${read.endpoint}`)
                  .toSorted()
                  .join(",")}`,
              );
            }
          });
          return Promise.resolve();
        });
        yield* browser.use("Open the today's app's page", (page) =>
          page.goto(`/org/${actors.organization.slug}/apps/${app.id}`),
        );
        yield* browser.use("The page has loaded", (page) =>
          page.getByText(name).first().waitFor({ timeout: 30_000 }),
        );
        yield* browser.use("The page settles", (page) => page.waitForLoadState("networkidle"));
        const requests = requested.filter((request) => !request.includes("/telemetry/")).toSorted();
        yield* Effect.logInfo(`today-page-requests ${JSON.stringify(requests)}`);
        const statements = yield* Effect.forEach([...traces].toSorted(), (trace) =>
          telemetry.query(trace).pipe(
            Effect.flatMap((result) =>
              result.data.some(
                (entry) => entry.span.tags["http.response.status_code"] !== undefined,
              )
                ? Effect.succeed(
                    result.data
                      .filter(({ span }) => span.operationName === "sql.execute")
                      .map(({ span }) =>
                        String(span.tags["db.query.text"] ?? "").replace(/\s+/g, " "),
                      ),
                  )
                : Effect.fail(new Error(`The trace ${trace} must reach the collector answered`)),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
          ),
        );
        const recorded = statements.flat().map(masked).toSorted();
        yield* Effect.logInfo(`today-page-statements ${JSON.stringify(recorded)}`);
        expect(recorded, "the page makes exactly the base's 4 statements").toEqual(
          [...baseStatements].toSorted(),
        );
        expect(recorded).toHaveLength(4);
        const others = [
          "GET /api/devtools",
          `GET /api/organizations/${actors.organization.id}/apps/app_*/icon`,
          "GET /api/self-host/update",
        ];
        const batched = [
          "BATCH appUi.location,catalog.list",
          ...others,
          "POST /api/dashboard/batch",
        ].toSorted();
        const split = [
          "GET /api/catalog",
          `GET /api/organizations/${actors.organization.id}/apps/app_*/ui`,
          ...others,
        ].toSorted();
        yield* Effect.logInfo(
          `today-page-reads ${requests.includes("POST /api/dashboard/batch") ? "batched" : "split"}`,
        );
        expect(
          [batched, split],
          "the page makes the base's requests: its two reads in one batch, or as the two requests the base sends when its batch splits",
        ).toContainEqual(requests);
        expect(
          requests.filter((request) => request.includes("/host") || request.includes("apps-host")),
          "a today's app's page asks the app host nothing",
        ).toEqual([]);

        const saved = yield* api.request(actors.owner, "POST", `${prefix}/apps`, {
          name: `${name} never deployed`,
          files: [{ path: "index.ts", content: source }, appsManifest],
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const neverDeployed = yield* body(
          Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) }),
          saved,
        );
        yield* Effect.addFinalizer(() =>
          Effect.ignore(api.request(actors.owner, "DELETE", `${prefix}/apps/${neverDeployed.id}`)),
        );
        expect(neverDeployed.activeVersion, "the app is saved and never deployed").toBeNull();
        requested.splice(0, requested.length);
        yield* browser.use("Open the never-deployed today's app's page", (page) =>
          page.goto(`/org/${actors.organization.slug}/apps/${neverDeployed.id}`),
        );
        yield* browser.use("The never-deployed page has loaded", (page) =>
          page.getByText(`${name} never deployed`).first().waitFor({ timeout: 30_000 }),
        );
        yield* browser.use("The never-deployed page settles", (page) =>
          page.waitForLoadState("networkidle"),
        );
        yield* Effect.logInfo(`today-never-deployed-requests ${JSON.stringify(requested)}`);
        expect(
          requested.filter((request) => request.includes("/host") || request.includes("apps-host")),
          "a today's never-deployed app's page asks the app host nothing",
        ).toEqual([]);
        requested.splice(0, requested.length);
        yield* browser.use("Open the organization's Apps page", (page) =>
          page.goto(`/org/${actors.organization.slug}/apps`),
        );
        yield* browser.use("The Apps page lists the today's app", (page) =>
          page.getByText(name, { exact: true }).first().waitFor({ timeout: 30_000 }),
        );
        yield* browser.use("The Apps page settles", (page) => page.waitForLoadState("networkidle"));
        yield* Effect.logInfo(`today-apps-page-requests ${JSON.stringify(requested)}`);
        expect(
          requested.filter((request) => request.includes("/host") || request.includes("apps-host")),
          "with only today's apps, the Apps page asks the app host nothing",
        ).toEqual([]);
      }),
    ),
  );

  it.effect(scenarios.selfHostAppsTodayDistInGit.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          evidence = yield* Evidence,
          telemetry = yield* Telemetry;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `Today dist ${randomUUID().slice(0, 8)}`,
          files: [{ path: "index.ts", content: source }, appsManifest],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(App, deployed);
        const path = `${prefix}/apps/${app.id}`;
        yield* Effect.addFinalizer(() => Effect.ignore(api.request(actors.owner, "DELETE", path)));
        const answer = (response: { readonly status: number; readonly body: unknown }) => ({
          status: response.status,
          body: masked(JSON.stringify(response.body)),
        });
        const lastTrace = (pathname: string) =>
          Effect.gen(function* () {
            const request = (yield* evidence.requests)
              .filter((entry) => entry.path === pathname)
              .at(-1);
            if (request === undefined)
              return yield* Effect.die(new Error(`No request evidence for ${pathname}`));
            return request.traceId;
          });
        const sourceSpans = (traceId: string) =>
          telemetry.query(traceId).pipe(
            Effect.flatMap((result) =>
              result.data.some(
                (entry) => entry.span.tags["http.response.status_code"] !== undefined,
              )
                ? Effect.succeed(
                    result.data
                      .filter(({ span }) => span.operationName.startsWith("source."))
                      .toSorted(
                        (left, right) =>
                          Date.parse(left.span.startTime) - Date.parse(right.span.startTime),
                      )
                      .map(({ span }) => span.operationName),
                  )
                : Effect.fail(new Error("The deploy's trace must reach the collector")),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
          );
        const commitAndDeploy = (files: ReadonlyArray<Record<string, string>>) =>
          Effect.gen(function* () {
            const before = yield* body(
              Workspace,
              yield* api.request(actors.owner, "GET", `${path}/workspace`),
            );
            const saved = yield* api.request(actors.owner, "POST", `${path}/commits`, {
              expected: before.revision.commit,
              files,
              message: "Save a built page",
            });
            if (saved.status !== 200) return { commit: answer(saved) };
            const committed = yield* body(Committed, saved);
            const deploy = yield* api.request(actors.owner, "POST", `${path}/deploy`, {
              commit: committed.revision.commit,
            });
            return {
              commit: answer(saved),
              deploy: answer(deploy),
              sourceSpans: yield* sourceSpans(yield* lastTrace(`${path}/deploy`)),
            };
          });
        const text = yield* commitAndDeploy([
          { path: "index.ts", content: source },
          appsManifest,
          { path: "ui/index.html", content: "<!doctype html><h1>today</h1>" },
          { path: "ui/dist/index.html", content: "<!doctype html><h1>built</h1>" },
          { path: "ui/dist/app.js", content: "console.log('built')" },
        ]);
        const binary = yield* commitAndDeploy([
          { path: "index.ts", content: source },
          appsManifest,
          { path: "ui/dist/logo.png", content: "iVBORw0KGgo=", encoding: "base64" },
        ]);
        const recorded = { text, binary };
        yield* evidence.json("today-dist-in-git.json", recorded);
        yield* Effect.logInfo(`today-dist-in-git ${JSON.stringify(recorded)}`);
      }),
    ),
  );
});
