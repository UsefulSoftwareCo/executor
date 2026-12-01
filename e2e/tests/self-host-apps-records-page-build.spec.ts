import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { pageBuildSandbox, sandboxedPageBuildWait } from "../support/page-build-kernel.ts";
import { selfHostPageRefusedBelowLandlock4 } from "../support/page-build-host.ts";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { withViteBuild } from "../support/vite-page.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({
  id: Schema.String,
  activeVersion: Schema.String,
  warnings: Schema.optional(Schema.Array(Schema.Struct({ code: Schema.String }))),
});
const Calls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      via: Schema.NullOr(Schema.String),
      reference: Schema.NullOr(Schema.String),
      caller: Schema.NullOr(Schema.String),
      durationMs: Schema.Number,
      outcome: Schema.String,
      page: Schema.NullOr(Schema.Struct({ installMs: Schema.Number, buildMs: Schema.Number })),
      error: Schema.NullOr(Schema.Struct({ message: Schema.NullOr(Schema.String) })),
    }),
  ),
});

const exampleFiles = Effect.map(readAppDirectory("packages/apps-next/example"), withViteBuild);

layer(HostedLive, { excludeTestServices: true })("Self-host records of a page build", (it) => {
  it.effect(
    scenarios.selfHostAppsRecordsPageBuild.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const sandbox = yield* pageBuildSandbox;
          if (!sandbox.builds) return yield* selfHostPageRefusedBelowLandlock4(sandbox.abi ?? -1);
          const api = yield* Api,
            actors = yield* Actors,
            evidence = yield* Evidence;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const files = yield* exampleFiles;
          expect(
            files.some((file) => file.path === "ui/index.html"),
            "the example app has a page to build",
          ).toBe(true);
          const deployed = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/apps/deploy`,
            {
              name: `Page build records ${randomUUID().slice(0, 8)}`,
              files: files.filter((file) => !file.path.startsWith("ui/dist/")),
            },
            {},
            sandboxedPageBuildWait,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const app = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
          );
          expect(app.warnings, "the page was built, not skipped").toBeUndefined();
          const row = yield* Effect.flatMap(
            api.request(
              actors.owner,
              "GET",
              `${prefix}/apps/${app.id}/records/calls?kind=internal&name=${encodeURIComponent("page built")}`,
            ),
            (response) => body(Calls, response),
          ).pipe(
            Effect.flatMap((page) =>
              page.calls[0] === undefined
                ? Effect.fail("no page built row yet")
                : Effect.succeed(page.calls[0]),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
          );
          yield* evidence.json("page-built-row.json", row);
          expect(row).toMatchObject({
            name: "page built",
            via: "deploy",
            reference: app.activeVersion,
            caller: null,
            outcome: "ok",
          });
          expect(row.page?.installMs, "the install's seconds are kept").toBeGreaterThan(0);
          expect(row.page?.buildMs, "vite build's seconds are kept").toBeGreaterThan(0);
          expect(row.durationMs).toBe(row.page!.installMs + row.page!.buildMs);
          expect(row.error?.message).toContain("Executor built the app's page (ui/) in a sandbox");
        }),
      ),
    600_000,
  );
});
