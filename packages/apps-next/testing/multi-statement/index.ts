/**
 * A fixture: one migration with several statements (a semicolon in a string, a comment, a
 * trigger with two statements in its body). Every one must run. `POST /later-migration` records
 * a migration this source doesn't have, as a later version's deploy would have.
 */
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

export const app = Layer.mergeAll(
  HttpRouter.add(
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
  ),
  HttpRouter.add(
    "POST",
    "/later-migration",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO apps_migrations (migration_id, name) VALUES (7, 'from_a_later_version')`;
      return HttpServerResponse.jsonUnsafe({ recorded: true });
    }).pipe(Effect.orDie),
  ),
);
