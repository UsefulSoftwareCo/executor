/**
 * The notes API's server side: Effect's `HttpApiBuilder` over the app's own
 * SQLite, for the signed-in member. Nothing here knows about the page.
 */
import { Changes, Session } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { SqlClient } from "effect/sql";
import { Api, type Note } from "./api.ts";

const signedIn = Session.current.pipe(Effect.mapError(() => new HttpApiError.Unauthorized()));

const NotesHandlers = HttpApiBuilder.group(
  Api,
  "notes",
  Effect.fn(function* (handlers) {
    const sql = yield* SqlClient.SqlClient;
    return handlers.handleAll({
      list: () =>
        Effect.gen(function* () {
          const { user } = yield* signedIn;
          return yield* sql<Note>`
            SELECT id, text, created_at FROM notes WHERE user_id = ${user.id} ORDER BY id`.pipe(
            Effect.orDie,
          );
        }),
      add: ({ payload }) =>
        Effect.gen(function* () {
          const { user } = yield* signedIn;
          const rows = yield* sql<Note>`
            INSERT INTO notes (user_id, text, created_at) VALUES (${user.id}, ${payload.text}, ${Date.now()})
            RETURNING id, text, created_at`.pipe(Effect.orDie);
          return rows[0]!;
        }),
    });
  }),
);

/**
 * When this copy of the app started: its Layer is built once each time
 * Executor starts it, and nothing of it is kept once Executor lets it go. A
 * later time than before means the app was let go and started again: the
 * example's way to show what wakes it.
 */
const Started = Layer.unwrap(
  Effect.sync(() => {
    const started = { at: Date.now(), id: crypto.randomUUID() };
    return HttpRouter.add(
      "GET",
      "/started",
      Effect.succeed(HttpServerResponse.jsonUnsafe(started)),
    );
  }),
);

/**
 * Something changed that the app's database cannot see (in Gmail, say): tell
 * open pages so they fetch again.
 */
const Refresh = HttpRouter.add(
  "POST",
  "/api/refresh",
  Effect.as(Changes.notify, HttpServerResponse.empty({ status: 204 })),
);

export const NotesHttp = Layer.mergeAll(
  HttpApiBuilder.layer(Api).pipe(Layer.provide(NotesHandlers)),
  Started,
  Refresh,
);
