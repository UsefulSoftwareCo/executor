import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { appsManifest } from "../support/apps-release.ts";
import { Browser } from "../support/browser.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const source = `import { defineApp, object, string, query, router } from "apps";
export default defineApp({}, {
  tools: router({ answer: query({ input: object({}), output: string() }, async () => "today") }),
});`;

const Saved = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  activeVersion: Schema.NullOr(Schema.String),
});

const BatchBody = Schema.Struct({
  reads: Schema.Array(
    Schema.Struct({ id: Schema.Number, group: Schema.String, endpoint: Schema.String }),
  ),
});
const BatchLine = Schema.Struct({ id: Schema.Number, status: Schema.Number });
const decodeBatchBody = Schema.decodeUnknownSync(Schema.fromJsonString(BatchBody));
const decodeBatchLine = Schema.decodeUnknownSync(Schema.fromJsonString(BatchLine));

const masked = (text: string, organization: string) =>
  text
    .replaceAll(organization, "<org>")
    .replace(/app_[0-9a-f-]{36}/gu, "app_*")
    .replace(
      /ver_[0-9a-f-]{36}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gu,
      "*",
    );

const asksAppHost = (entry: string) =>
  entry.endsWith("/host") || entry.includes("apps-host") || entry.includes("appHost.");

layer(HostedLive, { excludeTestServices: true })(
  "Cloud today's app page without the apps platform",
  (it) => {
    it.effect(scenarios.cloudAppsTodayPageWithoutAppsPlatform.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            browser = yield* Browser,
            evidence = yield* Evidence;
          const organization = actors.organization.id;
          const prefix = `/api/organizations/${organization}`;
          const name = `Today never deployed ${randomUUID().slice(0, 8)}`;
          const created = yield* api.request(actors.member, "POST", `${prefix}/apps`, {
            name,
            files: [{ path: "index.ts", content: source }, appsManifest],
          });
          expect(created.status, JSON.stringify(created.body)).toBe(200);
          const app = yield* body(Saved, created);
          yield* Effect.addFinalizer(() =>
            Effect.ignore(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`)),
          );
          expect(app.activeVersion, "the app is saved and never deployed").toBeNull();
          const hostRoute = yield* api.request(
            actors.member,
            "GET",
            `${prefix}/apps/${app.id}/host`,
          );
          expect(
            { status: hostRoute.status, body: hostRoute.body },
            "this Cloud is built with the apps platform off: its Api has no app host route and answers an empty 404",
          ).toEqual({ status: 404, body: null });
          const requested: Array<string> = [];
          const reads: Array<string> = [];
          const answered: Array<string> = [];
          const pending: Array<Promise<void>> = [];
          yield* browser.login(actors.member);
          yield* browser.use("Record the page's API requests and their answers", (page) => {
            page.on("request", (request) => {
              const url = new URL(request.url());
              if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/dashboard/api/"))
                return;
              requested.push(`${request.method()} ${masked(url.pathname, organization)}`);
              if (url.pathname.endsWith("/dashboard/batch")) {
                const batch = decodeBatchBody(request.postData() ?? "{}").reads.map(
                  (read) => `${read.group}.${read.endpoint}`,
                );
                reads.push(...batch);
                requested.push(`BATCH ${batch.toSorted().join(",")}`);
              }
            });
            page.on("response", (response) => {
              const request = response.request();
              const url = new URL(response.url());
              if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/dashboard/api/"))
                return;
              const line = `${request.method()} ${masked(url.pathname, organization)}`;
              answered.push(`${response.status()} ${line}`);
              if (!url.pathname.endsWith("/dashboard/batch") || response.status() !== 200) return;
              const names = new Map(
                decodeBatchBody(request.postData() ?? "{}").reads.map((read) => [
                  read.id,
                  `${read.group}.${read.endpoint}`,
                ]),
              );
              pending.push(
                response.text().then((text) =>
                  text
                    .split("\n")
                    .filter((entry) => entry.trim() !== "")
                    .map((entry) => decodeBatchLine(entry))
                    .forEach((entry) => {
                      answered.push(
                        `${entry.status} BATCH ${names.get(entry.id) ?? `read ${entry.id}`}`,
                      );
                    }),
                ),
              );
            });
            return Promise.resolve();
          });
          yield* browser.use("Open the never-deployed app's page", (page) =>
            page.goto(`/org/${actors.organization.slug}/apps/${app.id}`),
          );
          yield* browser.use("The page has loaded", (page) =>
            page.getByRole("heading", { name }).first().waitFor({ timeout: 30_000 }),
          );
          yield* browser.use("The page settles", (page) => page.waitForLoadState("networkidle"));
          yield* browser.use("The batch answers are read", () =>
            Promise.all(pending).then(() => undefined),
          );
          const requests = requested.toSorted();
          const answers = answered.toSorted();
          const shape = requests.includes("POST /api/dashboard/batch") ? "batched" : "unbatched";
          yield* Effect.logInfo(`today-never-deployed-page-reads ${shape}`);
          yield* Effect.logInfo(`today-never-deployed-page-requests ${JSON.stringify(requests)}`);
          yield* Effect.logInfo(`today-never-deployed-page-answers ${JSON.stringify(answers)}`);
          yield* evidence.json("today-never-deployed-page-requests.json", {
            shape,
            requests,
            reads: reads.toSorted(),
            answers,
          });
          expect(
            [...requests, ...reads].filter(asksAppHost),
            "with the apps platform off, a never-deployed today's app's page asks the app host nothing",
          ).toEqual([]);
          expect(
            answers.filter((entry) => entry.startsWith("404 ")),
            "nothing the page asks answers 404",
          ).toEqual([]);
          expect(
            requests.filter((request) => !request.includes("/telemetry/")),
            "the page's own requests, as the first setting-off stage run recorded them",
          ).toEqual(["GET /api/catalog"]);
        }),
      ),
    );
  },
);
