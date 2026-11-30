import type { Accounts } from "apps";
import { Clock, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { accounts } from "./accounts.ts";
import { markPrimed, member, saveMember, storeEvents, unstoredMedia } from "./cache.ts";
import { FetchMedia } from "./media.ts";
import { eventsPage, me } from "./x-api.ts";

export const xUserOf = (ownerId: string, account: Accounts.Account) =>
  Effect.gen(function* () {
    const known = yield* member(ownerId);
    if (known !== undefined) return known.x_user_id;
    const profile = yield* me(account);
    yield* saveMember(ownerId, profile.id, profile.username);
    return profile.id;
  });

export const fetchUnstoredMedia = (ownerId: string) =>
  Effect.gen(function* () {
    for (const mediaKey of yield* unstoredMedia(ownerId)) {
      yield* FetchMedia.execute({ ownerId, mediaKey }, { discard: true });
    }
  });

export const PageOutcome = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("page"),
    page: Schema.Finite,
    nextToken: Schema.NullOr(Schema.String),
    events: Schema.Finite,
    remaining: Schema.NullOr(Schema.Finite),
    resetAt: Schema.NullOr(Schema.Finite),
    at: Schema.Finite,
  }),
  Schema.Struct({
    kind: Schema.Literal("limited"),
    page: Schema.Finite,
    resetAt: Schema.Finite,
    at: Schema.Finite,
  }),
]);
export type PageOutcome = typeof PageOutcome.Type;

interface PageRow {
  readonly page: number;
  readonly next_token: string | null;
  readonly events: number;
  readonly rate_remaining: number | null;
  readonly rate_reset_at: number | null;
  readonly fetched_at: number;
}

const pageRow = (ownerId: string, page: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<PageRow>`
      SELECT page, next_token, events, rate_remaining, rate_reset_at, fetched_at
      FROM backfill_pages WHERE owner_id = ${ownerId} AND page = ${page}`;
    return rows[0];
  });

export const lastPage = (ownerId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<PageRow>`
      SELECT page, next_token, events, rate_remaining, rate_reset_at, fetched_at
      FROM backfill_pages WHERE owner_id = ${ownerId} ORDER BY page DESC LIMIT 1`;
    return rows[0];
  });

const fromRow = (row: PageRow): PageOutcome => ({
  kind: "page",
  page: row.page,
  nextToken: row.next_token,
  events: row.events,
  remaining: row.rate_remaining,
  resetAt: row.rate_reset_at,
  at: row.fetched_at,
});

export const fetchPage = (ownerId: string, page: number, token: string | null) =>
  Effect.gen(function* () {
    const kept = yield* pageRow(ownerId, page);
    if (kept !== undefined) return fromRow(kept);
    const account = yield* accounts.user.x.of(ownerId);
    const xUserId = yield* xUserOf(ownerId, account);
    const outcome = yield* eventsPage(account, token ?? undefined);
    const at = yield* Clock.currentTimeMillis;
    if (outcome.kind === "limited")
      return { kind: "limited", page, resetAt: outcome.resetAt, at } satisfies PageOutcome;
    const sql = yield* SqlClient.SqlClient;
    const row: PageRow = {
      page,
      next_token: outcome.page.meta?.next_token ?? null,
      events: outcome.page.data?.length ?? 0,
      rate_remaining: outcome.rate?.remaining ?? null,
      rate_reset_at: outcome.rate?.resetAt ?? null,
      fetched_at: at,
    };
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* storeEvents(
          ownerId,
          xUserId,
          outcome.page.data ?? [],
          outcome.page.includes?.media ?? [],
        );
        yield* sql`
          INSERT INTO backfill_pages (owner_id, page, request_token, next_token, events, rate_remaining, rate_reset_at, fetched_at)
          VALUES (${ownerId}, ${page}, ${token}, ${row.next_token}, ${row.events}, ${row.rate_remaining}, ${row.rate_reset_at}, ${at})`;
      }),
    );
    yield* fetchUnstoredMedia(ownerId);
    return fromRow(row);
  });

export const prime = (ownerId: string, account: Accounts.Account) =>
  Effect.gen(function* () {
    yield* xUserOf(ownerId, account);
    if ((yield* member(ownerId))?.primed_at != null) return;
    const outcome = yield* fetchPage(ownerId, 0, null);
    if (outcome.kind === "limited") return;
    yield* markPrimed(ownerId, yield* Clock.currentTimeMillis);
  });
