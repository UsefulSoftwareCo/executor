import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { hostedProductSteps, migrateProductSteps } from "../src/implementation/migrations.ts";
import { migrationDatabase } from "../testing/product-migrations.ts";
import declarations from "./product-migrations.verifies.ts";

const step = "19_removed_apps";
const earlier = Object.fromEntries(
  Object.keys(hostedProductSteps)
    .filter((name) => Number.parseInt(name, 10) < 19)
    .map((name) => [name, Effect.void]),
);

tests(declarations, {
  "numbers-have-no-gap": property(
    {},
    () =>
      Effect.sync(() => {
        const numbers = Object.keys(hostedProductSteps).map((name) => Number.parseInt(name, 10));
        expect(numbers).toEqual(numbers.map((_, index) => index + 1));
      }),
    { runs: 1 },
  ),
  "the-table-of-removed-apps-survives-a-revert": property(
    {},
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const start = (steps: Parameters<typeof migrateProductSteps>[1]) =>
          Effect.map(
            Effect.exit(migrateProductSteps("private_hosted_migrations", steps)),
            (exit) => exit._tag,
          );
        const release = { ...earlier, [step]: hostedProductSteps[step] };
        const apps = Effect.map(
          sql<{ readonly app: string }>`select app from hosted_removed_apps`,
          (rows) => rows.map((row) => row.app),
        );
        expect(yield* start(earlier)).toBe("Success");
        expect(yield* start(release)).toBe("Success");
        expect(yield* apps).toEqual([]);
        yield* sql`insert into hosted_removed_apps (app, owner) values ('app_one', 'here')`;
        expect(yield* start(earlier)).toBe("Success");
        expect(yield* apps).toEqual(["app_one"]);
        expect(yield* start(release)).toBe("Success");
        yield* sql`delete from private_hosted_migrations where migration_id = 19`;
        expect(yield* start(release)).toBe("Success");
        expect(yield* apps).toEqual(["app_one"]);
      }).pipe(Effect.provide(migrationDatabase)),
    { runs: 1 },
  ),
});
