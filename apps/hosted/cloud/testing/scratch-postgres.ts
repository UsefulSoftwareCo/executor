import { NodeServices } from "@effect/platform-node";
import { PgClient } from "@effect/sql-pg";
import { Context, Effect, FileSystem, Layer, Path, Redacted } from "effect";
import {
  createCluster,
  type Postgres,
  startPostgres,
} from "../../../../lab/src/implementation/postgres.ts";

export class PostgresLog extends Context.Service<PostgresLog, Pick<Postgres, "logged">>()(
  "executor/cloud/testing/PostgresLog",
) {}

export const scratchPostgres = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "scratch-postgres-" });
    const data = path.join(directory, "data");
    yield* createCluster(data, Redacted.make("scratch-password"));
    const settings = path.join(data, "postgresql.conf");
    yield* fs.writeFileString(settings, "\nautovacuum_naptime = '1s'\n", { flag: "a" });
    const postgres = yield* startPostgres(data, path.join(directory, "postgres.log"));
    return Layer.merge(
      PgClient.layer({ url: postgres.url, maxConnections: 4 }),
      Layer.succeed(PostgresLog, { logged: postgres.logged }),
    );
  }),
).pipe(Layer.provide(NodeServices.layer));
