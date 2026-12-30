// #region tool
import { Session } from "apps";
import { Effect, Schema } from "effect";
import { Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";

export const Item = Schema.Struct({ id: Schema.Finite, title: Schema.String });

export const AddItem = Tool.make("add_item", {
  description: "Add an item to the caller's list",
  parameters: Schema.Struct({ title: Schema.String }),
  success: Item,
  failure: Session.NoSession,
});

export const ListItems = Tool.make("list_items", {
  description: "List the caller's items",
  success: Schema.Array(Item),
  failure: Session.NoSession,
});

export const Items = Toolkit.make(AddItem, ListItems);

export const ItemsLive = Items.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return {
      add_item: ({ title }) =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          const rows = yield* sql<typeof Item.Type>`
            INSERT INTO items (user_id, title, created_at)
            VALUES (${user.id}, ${title}, ${Date.now()})
            RETURNING id, title`.pipe(Effect.orDie);
          return rows[0]!;
        }),
      list_items: () =>
        Effect.gen(function* () {
          const { user } = yield* Session.current;
          return yield* sql<typeof Item.Type>`
            SELECT id, title FROM items WHERE user_id = ${user.id} ORDER BY id`.pipe(Effect.orDie);
        }),
    };
  }),
);
// #endregion tool
