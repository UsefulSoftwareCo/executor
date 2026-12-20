import { Session } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

const Message = Schema.Struct({ id: Schema.String, sender_id: Schema.String, text: Schema.String });

const MyMessages = Tool.make("my_messages", {
  description: "The direct messages X has delivered to the caller since they linked X",
  success: Schema.Array(Message),
  failure: Session.NoSession,
  dependencies: [SqlClient.SqlClient],
}).annotate(Tool.Readonly, true);

export const Tools = Toolkit.make(MyMessages);

export const ToolsLive = Tools.toLayer({
  my_messages: () =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<typeof Message.Type>`
        SELECT id, sender_id, text FROM messages WHERE user_id = ${user.id} ORDER BY rowid`.pipe(
        Effect.orDie,
      );
    }),
});
