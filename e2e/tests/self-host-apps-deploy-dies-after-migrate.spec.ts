import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, Schedule, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import { appsHostWorkerd } from "../support/apps-host-process.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { appAddress, selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const manifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "dies-after-migrate",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

const version = (name: string, migrations: ReadonlyArray<{ path: string; content: string }>) => [
  manifest,
  ...migrations,
  {
    path: "index.ts",
    content: `import { Access } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
export const access = Access.declare({ public: ["/shape"] });
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/shape", Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql\`SELECT * FROM items ORDER BY id\`;
    return HttpServerResponse.text(JSON.stringify({ version: "${name}", rows }));
  }).pipe(Effect.orDie)),
);
`,
  },
];

const first = {
  path: "migrations/0001_items.sql",
  content: "CREATE TABLE items (id INTEGER PRIMARY KEY); INSERT INTO items (id) VALUES (1);",
};
const second = {
  path: "migrations/0002_note.sql",
  content: "ALTER TABLE items ADD COLUMN note TEXT NOT NULL DEFAULT 'added by v2';",
};

const Shape = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);
const Rows = Schema.Struct({ rows: Schema.Array(Schema.Array(Schema.Unknown)) });
const Health = Schema.Struct({
  health: Schema.Struct({
    unknownMigrations: Schema.NullOr(
      Schema.Struct({ migrations: Schema.Array(Schema.String), message: Schema.String }),
    ),
  }),
});

layer(HostedLive, { excludeTestServices: true })("Self-host deploy dies after migrate", (it) => {
  it.effect(
    scenarios.selfHostAppsHostDeployDiesAfterMigrate.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, appHost } = yield* selfHostAppsHostSetup;
          const target = yield* Target,
            evidence = yield* Evidence;
          const owner = actors.owner;
          const app = yield* deploy(
            owner,
            `Dies after migrate ${randomUUID().slice(0, 8)}`,
            version("v1", [first]),
          );
          const host = yield* appHost(app);
          const redeploy = (files: ReadonlyArray<unknown>) =>
            api.request(owner, "POST", `${prefix}/apps/${app.id}/deploy`, { files });
          const shape = appAddress(target.metadata.origin, host, "/shape").pipe(
            Effect.flatMap((answer) =>
              answer.status === 200
                ? Schema.decodeUnknownEffect(Shape)(answer.text)
                : Effect.fail(new Error(`/shape answered ${answer.status}`)),
            ),
          );
          const query = (sql: string) =>
            Effect.flatMap(
              api.request(owner, "POST", `${prefix}/apps/${app.id}/records/query`, { sql }),
              (response) =>
                response.status === 200
                  ? body(Rows, response)
                  : Effect.fail(new Error(`records answered ${response.status}`)),
            );
          const migrateRows = query(
            "SELECT outcome, error_tag FROM records_invocations WHERE kind = 'migrate' ORDER BY started_at",
          );
          const health = Effect.flatMap(
            api.request(owner, "GET", `${prefix}/apps/${app.id}/records/calls`),
            (response) => body(Health, response),
          );

          const before = yield* shape.pipe(
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          );
          expect(before, "v1 runs over its own schema").toEqual({
            version: "v1",
            rows: [{ id: 1 }],
          });
          const migratedBefore = yield* migrateRows;
          const redeployStarted = Date.now();
          const redeploying = yield* Effect.forkChild(redeploy(version("v2", [first, second])));
          const paused = yield* migrateRows.pipe(
            Effect.flatMap((found) =>
              found.rows.length > migratedBefore.rows.length
                ? Effect.succeed(found)
                : Effect.fail(new Error("v2 has not migrated yet")),
            ),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 180 }),
          );
          const migratedAfterMs = Date.now() - redeployStarted;
          const pid = yield* appsHostWorkerd(target.directory);
          process.kill(pid, "SIGKILL");
          const failed = yield* Fiber.join(redeploying);
          const after = yield* shape.pipe(
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
          );
          const ledger = yield* migrateRows.pipe(
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
          );
          const warned = yield* health;
          const died = yield* query(
            "SELECT outcome, error_tag, error_message FROM records_invocations WHERE name = 'deploy died'",
          );
          const redeployed = yield* redeploy(version("v2", [first, second]));
          const last = yield* shape.pipe(
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 20 }),
          );
          const cleared = yield* health;
          yield* evidence.json("deploy-dies-after-migrate.json", {
            warned: warned.health,
            died: died.rows,
            cleared: cleared.health,
            before,
            migratedBefore: migratedBefore.rows,
            migratedAfterMs,
            paused: paused.rows,
            failed: { status: failed.status, body: failed.body },
            after,
            ledger: ledger.rows,
            redeployed: { status: redeployed.status, body: redeployed.body },
            last,
          });

          expect(failed.status, "the deploy that died is refused").not.toBe(200);
          expect(
            (failed.body as { readonly _tag?: unknown } | null)?._tag,
            "with a named error",
          ).toMatch(/^[A-Z][A-Za-z]+$/u);
          expect(
            JSON.stringify(failed.body),
            "and says the app's database was changed by the migration that ran",
          ).toMatch(/database was changed by 0002_.*note/u);
          expect(after.version, "the old version still answers").toBe("v1");
          expect(after.rows, "over the schema v2's migration left").toEqual([
            { id: 1, note: "added by v2" },
          ]);
          expect(
            warned.health.unknownMigrations?.migrations.length,
            "health warns of the one migration the active version's source lacks",
          ).toBe(1);
          expect(warned.health.unknownMigrations?.migrations[0]).toMatch(/^0002_.*note/u);
          expect(
            died.rows,
            "the records say the deploy died after its migrations ran",
          ).toMatchObject([["error", "UnknownMigrations", expect.stringContaining("0002_")]]);
          expect(
            ledger.rows,
            "the records say v1's migrate ran, and v2's ran before the host died",
          ).toEqual([
            ["ok", null],
            ["ok", null],
          ]);
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          expect(last, "the redeploy runs v2 over v2's schema").toEqual({
            version: "v2",
            rows: [{ id: 1, note: "added by v2" }],
          });
          expect(cleared.health.unknownMigrations, "and the warning is cleared").toBeNull();
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
