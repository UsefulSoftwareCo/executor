import { Accounts } from "apps";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { accounts } from "./accounts.ts";
import * as Gmail from "./gmail.ts";
import { settings } from "./settings.ts";

export const hooks = Accounts.hooks(accounts, {
  onLink: ({ account }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const topic = yield* settings.PUBSUB_TOPIC.pipe(Effect.orDie);
      if (topic !== "") yield* Gmail.watch(account, topic);
      yield* sql`INSERT INTO mailboxes (account_id, user_id, email, watched)
        VALUES (${account.id}, ${account.userId!}, ${account.externalId}, ${topic === "" ? 0 : 1})
        ON CONFLICT (account_id) DO UPDATE SET
          email = coalesce(excluded.email, mailboxes.email),
          watched = excluded.watched`;
    }),
  onUnlink: ({ account }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ watched: number }>`
        SELECT watched FROM mailboxes WHERE account_id = ${account.id}`;
      if (rows[0]?.watched === 1) yield* Gmail.stopWatching(account);
      yield* sql`DELETE FROM mailboxes WHERE account_id = ${account.id}`;
    }),
});
