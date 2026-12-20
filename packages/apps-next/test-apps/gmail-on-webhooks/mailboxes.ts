import type { Accounts } from "apps";
import { Effect, Option } from "effect";
import { SqlClient } from "effect/sql";
import * as Gmail from "./gmail.ts";
import { markInboxSeen } from "./triage.ts";

export const watchMailbox = (account: Accounts.Account, email: string | null, topicName: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const known = yield* sql`SELECT 1 FROM mailboxes WHERE user_id = ${account.userId!}`;
    if (known.length === 0) yield* markInboxSeen(account);
    const watched = topicName === "" ? null : yield* Gmail.watch(account, topicName);
    yield* sql`INSERT INTO mailboxes (user_id, email, watch_expires_at)
      VALUES (${account.userId!}, ${email}, ${watched?.expiresAt ?? null})
      ON CONFLICT (user_id) DO UPDATE SET
        email = coalesce(excluded.email, mailboxes.email),
        watch_expires_at = excluded.watch_expires_at`;
    return { expiresAt: watched?.expiresAt ?? null };
  });

export const forgetMailbox = (account: Accounts.Account, expiresAt: number | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    if (expiresAt !== null) yield* Gmail.stopWatching(account);
    yield* sql`DELETE FROM mailboxes WHERE user_id = ${account.userId!}`;
  });

export const memberOf = (email: string) =>
  Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
    Effect.map(
      sql<{ user_id: string }>`SELECT user_id FROM mailboxes WHERE lower(email) = lower(${email})`,
      (rows) => Option.fromNullishOr(rows[0]?.user_id),
    ),
  );
