import { layerLocalRuntime, Runtime } from "@alchemy.run/cloudflare-runtime/core";
import { R2Bucket } from "@alchemy.run/cloudflare-runtime/core/bindings";
import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, ConfigProvider, Effect, FileSystem, Layer, Path, Schema } from "effect";
import { NodeServices } from "@effect/platform-node";
import { freshConnectionHttpClient } from "../src/implementation/fresh-connections.ts";
import { holdSharedDatabases } from "../src/implementation/shared-databases.ts";
import { startErrors } from "../src/implementation/start-errors.ts";
import declarations from "./cloud-start.verifies.ts";

const cloudProcesses = (storage: string, home: string, count: number) =>
  Effect.gen(function* () {
    const runtime = yield* Layer.build(
      layerLocalRuntime({ directory: storage }).pipe(
        Layer.provide(Layer.mergeAll(NodeServices.layer, freshConnectionHttpClient)),
        Layer.provide(
          ConfigProvider.layer(ConfigProvider.fromUnknown({ CLOUDFLARE_RUNTIME_HOME: home })),
        ),
      ),
    );
    const engine = yield* Runtime.pipe(Effect.provideContext(runtime));
    return yield* Effect.forEach(
      Array.from({ length: count }, (_, at) => at),
      (at) =>
        engine
          .start({
            name: `part-${at}`,
            compatibilityDate: "2026-08-31",
            // external: workerd prints a notice about this flag, as it does for Cloud's Workers, and the runtime takes that notice for the cause of any failure and doesn't try again.
            compatibilityFlags: ["nodejs_compat"],
            modules: [
              {
                name: "main.js",
                type: "ESModule",
                content: "export default { fetch: () => new Response(null) };",
              },
            ],
            bindings: [R2Bucket.local({ binding: "AppBuilds" })],
          })
          .pipe(
            Effect.provideContext(runtime),
            Effect.as("started"),
            Effect.catch((error) => Effect.succeed(JSON.stringify(error))),
          ),
      { concurrency: "unbounded" },
    );
  });

// external: what alchemy dev printed in the start of 2 January 2027, 00:28 UTC, that waited 600 seconds.
const lockedOut = (part: string) => [
  `[00:28:32.666] ERROR (#541): [${part}] Error {`,
  "  _tag: 'ConfigError',",
  "  subtag: 'WorkerdUserScript',",
  "  message: 'The compatibility flag nodejs_compat became the default as of 2026-08-04 so does not need to be specified anymore.',",
  "  detail: {",
  "      '*** Uncaught exception ***\\n' +",
  "      'workerd/util/sqlite.c++:914: failed: SQLite failed; dbErrorMessage(prepareResult, db) = database is locked: SQLITE_BUSY',",
  "    exitCode: 1,",
  "  }",
  "}",
];
const harmless = [
  "[00:28:12.780] INFO (#4324): [AppData] ready at http://localhost:1374",
  "[00:28:22.446] INFO (#16029): [AppData] created (local) (18.2s)",
  "[19:30:46.275] INFO (#4471): [Site] marketing:build        | 19:30:46 [ERROR] Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'x.mjs'",
  "marketing:build        | 19:30:46 [ERROR] Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'x.mjs'",
  "[00:28:34.822] WARN (#1728): Found 1 invalid redirect rule:",
  "[AppData] Error: a line the part's own code printed",
  "    at moduleResolve (node:internal/modules/esm/resolve:879:10)",
] as const;

tests(declarations, {
  "one-clouds-processes-never-lock-each-other-out": property(
    { storage: Schema.Literals(["new", "left by an earlier Cloud"]) },
    ({ storage }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "lab-cloud-start-" });
        const local = path.join(directory, "local");
        const home = path.join(directory, "home");
        const start = Effect.scoped(
          holdSharedDatabases({ storage: local, home }).pipe(
            Effect.andThen(cloudProcesses(local, home, 6)),
          ),
        );
        if (storage !== "new") yield* start;
        expect(yield* start).toEqual(Array.from({ length: 6 }, () => "started"));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 4 },
  ),
  "a-reported-start-error-ends-the-start": property(
    {
      before: Schema.Array(Schema.Literals(harmless)),
      after: Schema.Array(Schema.Literals(harmless)),
      error: Schema.Literals(["none", "of a part that is starting", "of a part that is up"]),
      hoursLater: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })),
    },
    ({ before, after, error, hoursLater }) =>
      Effect.scoped(
        Effect.gen(function* () {
          const clock = yield* makeControlledClock(0);
          const reports: Array<string> = [];
          const read = startErrors({
            scope: yield* Effect.scope,
            isUp: (part) => Effect.succeed(part === "McpServer"),
            report: (detail) => Effect.sync(() => void reports.push(detail)),
          });
          const starting = error === "of a part that is starting";
          const lines = [
            ...before,
            ...(error === "none" ? [] : lockedOut(starting ? "AppData" : "McpServer")),
            ...after,
          ];
          yield* Effect.gen(function* () {
            for (const line of lines) yield* read(line);
            expect((yield* clock.pending).length, "only a reported error is waited on").toBe(
              starting ? 1 : 0,
            );
            yield* clock.advance(starting ? 1_000 : hoursLater * 3_600_000);
          }).pipe(Effect.provideService(Clock.Clock, clock.clock));
          expect(reports.length).toBe(starting ? 1 : 0);
          if (!starting) return;
          expect(reports[0]).toContain("AppData reported an error");
          expect(reports[0]).toContain("database is locked: SQLITE_BUSY");
        }),
      ),
  ),
});
