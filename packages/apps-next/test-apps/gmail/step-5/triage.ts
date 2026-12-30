import { Changes, type Accounts } from "apps";
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { Activity, Workflow } from "effect/workflow";
import { accounts } from "./accounts.ts";
import * as Gmail from "./gmail.ts";
import { SendFailed } from "./hold.ts";

const newsletterHeaders = ["list-unsubscribe", "list-id"];

export const isNewsletter = (headers: Readonly<Record<string, string>>) =>
  newsletterHeaders.some((name) => headers[name] !== undefined);

const untriaged = (userId: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    if (ids.length === 0) return [];
    const seen = yield* sql<{ message_id: string }>`
      SELECT message_id FROM triaged WHERE user_id = ${userId} AND ${sql.in("message_id", ids)}`;
    const known = new Set(seen.map((row) => row.message_id));
    return ids.filter((id) => !known.has(id));
  });

const markTriaged = (userId: string, id: string, archived: boolean) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    yield* sql`INSERT OR IGNORE INTO triaged (user_id, message_id, archived, at)
      VALUES (${userId}, ${id}, ${archived ? 1 : 0}, ${now})`;
  });

export const markInboxSeen = (account: Accounts.Account) =>
  Effect.gen(function* () {
    const ids = yield* Gmail.inboxIds(account, 100);
    for (const id of yield* untriaged(account.userId!, ids)) {
      yield* markTriaged(account.userId!, id, false);
    }
  }).pipe(Effect.orDie);

export const triageInbox = (account: Accounts.Account) =>
  Effect.gen(function* () {
    const userId = account.userId!;
    const archived: Array<string> = [];
    for (const id of yield* untriaged(userId, yield* Gmail.inboxIds(account, 50))) {
      const newsletter = isNewsletter(yield* Gmail.headers(account, id));
      if (newsletter) {
        yield* Gmail.archive(account, id);
        archived.push(id);
      }
      yield* markTriaged(userId, id, newsletter);
    }
    if (archived.length > 0) yield* Changes.notify;
    return archived;
  }).pipe(Effect.catchTag("SqlError", Effect.die));

export const Triage = Workflow.make("Triage", {
  payload: { userId: Schema.String, reason: Schema.String },
  success: Schema.Array(Schema.String),
  error: SendFailed,
  idempotencyKey: ({ userId, reason }) => `${userId}:${reason}`,
});

export const TriageLive = Triage.toLayer(({ userId }) =>
  Activity.make({
    name: "triage",
    success: Schema.Array(Schema.String),
    error: SendFailed,
    execute: Effect.flatMap(accounts.user.gmail.of(userId), triageInbox),
  }),
);
