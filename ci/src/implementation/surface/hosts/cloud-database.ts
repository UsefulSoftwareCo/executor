import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigProvider, Effect, Layer, Redacted } from "effect";
import type { DatabaseSchema } from "../../../contracts/surface.ts";
import { readDatabaseSchema } from "../database-catalog.ts";
import { hostArguments } from "./arguments.ts";

const { directory, output, environment } = hostArguments();
const origin = "https://executor.invalid";
const secret = "s".repeat(48);
const configuration = ConfigProvider.fromUnknown({
  ...environment,
  BETTER_AUTH_URL: origin,
  BETTER_AUTH_SECRET: secret,
  GOOGLE_CLIENT_ID: "surface-google",
  GOOGLE_CLIENT_SECRET: "surface-google-secret",
  GITHUB_CLIENT_ID: "surface-github",
  GITHUB_CLIENT_SECRET: "surface-github-secret",
});

const { persistentPgliteLayer } = await import("fumadb-effect/pglite");
const { makeAuthDatabase } = await import("@executor-js/mcp-auth/node-database");
const { migrateHostedSchemas } = await import("@executor-js/hosted-server/migrations");
const { cloudAuthOptions, cloudAuthSettings } =
  await import("../../../../../apps/hosted/cloud/src/implementation/auth-options.ts");
const { unavailableAuthEmail } =
  await import("../../../../../apps/hosted/cloud/src/contracts/email.ts");
const { cloudMigrations } =
  await import("../../../../../apps/hosted/cloud/src/implementation/migrations.ts");

const database = join(directory, "cloud.pglite");

const migrate = Effect.gen(function* () {
  const settings = yield* cloudAuthSettings;
  const db = yield* makeAuthDatabase;
  yield* migrateHostedSchemas(
    {
      ...cloudAuthOptions({ ...settings, rateLimitEnabled: true }, [], unavailableAuthEmail),
      database: { db, type: "postgres", transaction: true },
      secret: Redacted.value(Redacted.make(secret)),
    },
    cloudMigrations,
  );
}).pipe(
  Effect.scoped,
  Effect.provide(Layer.unwrap(Effect.succeed(persistentPgliteLayer(database)))),
);

NodeRuntime.runMain(
  Effect.gen(function* () {
    yield* migrate;
    const schema: DatabaseSchema = yield* Effect.promise(() =>
      readDatabaseSchema("cloud", database),
    );
    yield* Effect.sync(() => writeFileSync(output, JSON.stringify(schema)));
  }).pipe(
    Effect.provide(NodeServices.layer),
    Effect.provideService(ConfigProvider.ConfigProvider, configuration),
  ),
);
