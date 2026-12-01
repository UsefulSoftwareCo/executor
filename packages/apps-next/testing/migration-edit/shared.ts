import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

export const app = HttpRouter.add(
  "POST",
  "/caught",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const caught = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT INTO notes (text) VALUES ('first')`;
        const duplicate = yield* sql`INSERT INTO notes (text) VALUES ('first')`.pipe(
          Effect.as("inserted"),
          Effect.catchTag("SqlError", (error) => Effect.succeed(error.message)),
        );
        yield* sql`INSERT INTO notes (text) VALUES ('second')`;
        return duplicate;
      }),
    );
    const rows = yield* sql<{ text: string }>`SELECT text FROM notes ORDER BY id`;
    return HttpServerResponse.jsonUnsafe({ caught, notes: rows.map((row) => row.text) });
  }).pipe(Effect.orDie),
);
