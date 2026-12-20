/**
 * Not one of the example apps: the platform's own check that `apps/testing` runs a `.sql`
 * migration as Executor does, every statement or none.
 */
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

export const app = HttpRouter.add(
  "POST",
  "/notes",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO notes (text) VALUES ('second')`;
    return HttpServerResponse.jsonUnsafe({
      notes: yield* sql`SELECT text FROM notes ORDER BY id`,
      log: yield* sql`SELECT note_id, event FROM note_log ORDER BY rowid`,
      indexes:
        yield* sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'note_log_note'`,
    });
  }).pipe(Effect.orDie),
);
