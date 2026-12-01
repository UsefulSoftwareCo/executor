import { Session } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

const PullRequest = Schema.Struct({
  title: Schema.String,
  url: Schema.String,
  action: Schema.String,
});

const MyPullRequests = Tool.make("my_pull_requests", {
  description:
    "The pull request events GitHub has sent for the caller's own repository since they linked GitHub, newest last",
  success: Schema.Array(PullRequest),
  failure: Session.NoSession,
  dependencies: [SqlClient.SqlClient],
}).annotate(Tool.Readonly, true);

export const Tools = Toolkit.make(MyPullRequests);

export const ToolsLive = Tools.toLayer({
  my_pull_requests: () =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<typeof PullRequest.Type>`
        SELECT title, url, action FROM pull_requests WHERE user_id = ${user.id} ORDER BY id`.pipe(
        Effect.orDie,
      );
    }),
});
