import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { withViteBuild } from "../support/vite-page.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { localPageBuildWarnings, pageBuildSandbox } from "../support/page-build-kernel.ts";
import { localPageRefusedBelowLandlock4 } from "../support/page-build-host.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, activeVersion: Schema.String }),
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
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

layer(TestLive, { excludeTestServices: true })("Local records of a page build", (it) => {
  it.effect(
    scenarios.localAppsRecordsPageBuild.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const sandbox = yield* pageBuildSandbox;
          if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const files = yield* exampleFiles;
          expect(
            files.some((file) => file.path === "ui/index.html"),
            "the example app has a page to build",
          ).toBe(true);
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Page build records",
              files: files.filter((file) => !file.path.startsWith("ui/dist/")),
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app, warnings } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          expect(
            warnings,
            "the page was built, not skipped, with only the kernel's signal warning below Linux 6.12",
          ).toEqual(yield* localPageBuildWarnings);
          const row = yield* Effect.flatMap(
            session.send(
              "GET",
              `/api/apps/${app.id}/records/calls?kind=internal&name=${encodeURIComponent("page built")}`,
              undefined,
              headers,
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
