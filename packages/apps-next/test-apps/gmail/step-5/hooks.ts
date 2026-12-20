import { Accounts } from "apps";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { accounts } from "./accounts.ts";
import * as Gmail from "./gmail.ts";
import { settings } from "./settings.ts";
import { markInboxSeen } from "./triage.ts";

const topic = settings.PUBSUB_TOPIC.pipe(Effect.orDie);

export const register = (account: Accounts.Account, email: string | null, topicName: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const watched = topicName === "" ? null : yield* Gmail.watch(account, topicName);
    yield* sql`INSERT INTO mailboxes (user_id, email, watch_expires_at)
      VALUES (${account.userId!}, ${email}, ${watched?.expiresAt ?? null})
      ON CONFLICT (user_id) DO UPDATE SET
        email = coalesce(excluded.email, mailboxes.email),
        watch_expires_at = excluded.watch_expires_at`;
  });

export const hooks = Accounts.hooks(accounts, {
  onLink: ({ account }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const known = yield* sql`SELECT 1 FROM mailboxes WHERE user_id = ${account.userId!}`;
      if (known.length === 0) yield* markInboxSeen(account);
      yield* register(account, account.externalId, yield* topic);
    }),
  onUnlink: ({ account }) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ watch_expires_at: number | null }>`
        SELECT watch_expires_at FROM mailboxes WHERE user_id = ${account.userId!}`;
      const expiresAt = rows[0]?.watch_expires_at;
      if (expiresAt !== null && expiresAt !== undefined) yield* Gmail.stopWatching(account);
      yield* sql`DELETE FROM mailboxes WHERE user_id = ${account.userId!}`;
    }),
});
