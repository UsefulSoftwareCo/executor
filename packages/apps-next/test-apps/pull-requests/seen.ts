import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { Workflow } from "effect/workflow";

export const Seen = Workflow.make("Seen", {
  payload: {
    userId: Schema.String,
    title: Schema.String,
    url: Schema.String,
    action: Schema.String,
  },
  idempotencyKey: ({ userId, url, action }) => `${userId}:${url}:${action}`,
});

export const SeenLive = Seen.toLayer((pull) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO pull_requests (user_id, title, url, action) VALUES (${pull.userId}, ${pull.title}, ${pull.url}, ${pull.action})`;
  }).pipe(Effect.orDie),
);
