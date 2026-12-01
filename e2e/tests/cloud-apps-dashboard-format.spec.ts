import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { appsManifest } from "../support/apps-release.ts";
import { Browser } from "../support/browser.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { methodsApp } from "../support/echo-app.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ id: Schema.String });

layer(HostedLive, { excludeTestServices: true })("Cloud app page format", (it) => {
  it.effect(scenarios.cloudAppsDashboardFormat.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          actors = yield* Actors,
          browser = yield* Browser,
          evidence = yield* Evidence;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const deploy = (name: string, files: ReadonlyArray<unknown>) =>
          Effect.gen(function* () {
            const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
              name,
              files,
            });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            const app = yield* body(Deployed, deployed);
            yield* Effect.addFinalizer(() =>
              Effect.ignore(api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`)),
            );
            return app;
          });
        const suffix = randomUUID().slice(0, 8);
        const next = yield* deploy(`Format next ${suffix}`, methodsApp(`format-${suffix}`));
        const today = yield* deploy(`Format today ${suffix}`, [
          {
            path: "index.ts",
            content: `import { defineApp, router } from "apps";\nexport default defineApp({}, async () => ({ tools: router({}) }));\n`,
          },
          appsManifest,
        ]);
        const activeVersionOf = Effect.gen(function* () {
          const read = yield* body(
            Schema.Struct({ activeVersion: Schema.NullOr(Schema.String) }),
            yield* api.request(actors.owner, "GET", `${prefix}/apps/${today.id}`),
          );
          if (read.activeVersion === null)
            return yield* Effect.fail(
              new Error("The today's-format app has no active version yet"),
            );
          return read.activeVersion;
        });
        const todaysVersion = yield* activeVersionOf.pipe(
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 60 }),
        );
        const requested: Array<string> = [];
        yield* browser.login(actors.owner);
        yield* browser.use("Record the dashboard's requests", (page) => {
          page.on("request", (request) => {
            requested.push(new URL(request.url()).pathname);
          });
          return Promise.resolve();
        });
        const appPage = (id: string) => `/org/${actors.organization.slug}/apps/${id}`;
        yield* browser.use("Open the new-format app's page", (page) => page.goto(appPage(next.id)));
        yield* browser.use("The page shows the new-format overview", (page) =>
          page.getByRole("region", { name: "App runs preview" }).waitFor({ timeout: 30_000 }),
        );
        const beforeToday = requested.length;
        yield* browser.use("Open the today's-format app's page", (page) =>
          page.goto(appPage(today.id)),
        );
        yield* browser.use("The today's-format page has loaded", (page) =>
          page
            .getByRole("heading", { name: `Format today ${suffix}` })
            .first()
            .waitFor(),
        );
        const todaysRuns = yield* browser.use("The today's page has no runs preview", (page) =>
          page.getByRole("region", { name: "App runs preview" }).count(),
        );
        const todaysRequests = requested.slice(beforeToday);
        yield* evidence.json("dashboard-format.json", {
          todaysVersion,
          next: requested.slice(0, beforeToday).filter((path) => path.endsWith("/host")),
          today: todaysRequests,
        });
        expect(todaysRuns).toBe(0);
        expect(
          todaysRequests.filter((path) => path.endsWith(`/apps/${today.id}/host`)),
          "a versioned today's app's page asks the app host nothing",
        ).toEqual([]);
        expect(
          requested.slice(0, beforeToday).filter((path) => path.endsWith(`/apps/${next.id}/host`))
            .length,
          "the new-format app's page reads the app host's facts",
        ).toBeGreaterThan(0);
      }),
    ),
  );
});
