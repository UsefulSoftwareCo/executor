import { Clock, Effect } from "effect";
import { Hex } from "effect/encoding";
import { SqlClient } from "effect/sql";

const keptFor = 7 * 24 * 60 * 60 * 1000;
const kept = 1000;

export const handleFor = 10 * 60 * 1000;

export type Claim =
  | {
      readonly _tag: "Claimed";
      readonly path: string;
      readonly earlier: string | undefined;
      readonly id: string;
      readonly claim: string;
      readonly until: number;
    }
  | { readonly _tag: "Handled" }
  | { readonly _tag: "Handling" };

/** The address one member's deliveries are claimed under. A URL path never holds a "#". */
export const memberAddress = (path: string, userId: string | null) =>
  userId === null ? `${path}#` : `${path}#${userId}`;

const byMembers = "members";

/**
 * Claims a delivery for `path`. `earlier` is the address a build from before members had their own
 * claims uses for the same deliveries. A claim such a build made there still answers, so an upgrade
 * handles nothing again. Each claim made here also marks that address, so going back to such a
 * build handles nothing again either; the mark is not a claim to this code.
 */
export const claim = (path: string, id: string, earlier?: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const now = yield* Clock.currentTimeMillis;
    const mine = Hex.encode(crypto.getRandomValues(new Uint8Array(16)));
    yield* sql.unsafe(
      "CREATE TABLE IF NOT EXISTS apps_webhook_claims (path TEXT NOT NULL, id TEXT NOT NULL, claim TEXT NOT NULL, claimed_at INTEGER NOT NULL, handled INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (path, id))",
    ).raw;
    yield* sql`DELETE FROM apps_webhook_claims WHERE claimed_at < ${now - keptFor}`;
    if (earlier !== undefined) {
      const before = yield* sql<{ readonly handled: number }>`SELECT handled
        FROM apps_webhook_claims WHERE path = ${earlier} AND id = ${id} AND claim <> ${byMembers}
        AND (handled = 1 OR claimed_at > ${now - handleFor})`;
      if (before.length > 0)
        return (before[0]?.handled === 1 ? { _tag: "Handled" } : { _tag: "Handling" }) as Claim;
    }
    const taken = yield* sql`INSERT INTO apps_webhook_claims (path, id, claim, claimed_at)
      VALUES (${path}, ${id}, ${mine}, ${now}) ON CONFLICT DO NOTHING RETURNING id`;
    const resumed =
      taken.length === 1
        ? taken
        : yield* sql`UPDATE apps_webhook_claims SET claim = ${mine}, claimed_at = ${now}
            WHERE path = ${path} AND id = ${id} AND handled = 0
            AND claimed_at <= ${now - handleFor} RETURNING id`;
    if (resumed.length === 1) {
      yield* sql`DELETE FROM apps_webhook_claims WHERE rowid IN (
        SELECT rowid FROM apps_webhook_claims WHERE path = ${path} AND handled = 1
        ORDER BY claimed_at LIMIT max(0, (SELECT count(*) FROM apps_webhook_claims WHERE path = ${path}) - ${kept}))`;
      if (earlier !== undefined) {
        yield* sql`INSERT INTO apps_webhook_claims (path, id, claim, claimed_at)
          VALUES (${earlier}, ${id}, ${byMembers}, ${now})
          ON CONFLICT (path, id) DO UPDATE SET claim = ${byMembers}, claimed_at = ${now}`;
        yield* sql`DELETE FROM apps_webhook_claims WHERE rowid IN (
          SELECT rowid FROM apps_webhook_claims
          WHERE path = ${earlier} AND claim = ${byMembers}
          AND (handled = 1 OR claimed_at <= ${now - handleFor})
          ORDER BY claimed_at LIMIT max(0, (SELECT count(*) FROM apps_webhook_claims
            WHERE path = ${earlier} AND claim = ${byMembers}) - ${kept}))`;
      }
      return { _tag: "Claimed", path, earlier, id, claim: mine, until: now + handleFor } as Claim;
    }
    const rows = yield* sql<{ readonly handled: number }>`SELECT handled
      FROM apps_webhook_claims WHERE path = ${path} AND id = ${id}`;
    return (rows[0]?.handled === 1 ? { _tag: "Handled" } : { _tag: "Handling" }) as Claim;
  }).pipe(Effect.orDie);

export const within = <A, E, R>(claimed: Claim | undefined, handling: Effect.Effect<A, E, R>) =>
  claimed?._tag !== "Claimed"
    ? handling
    : Effect.flatMap(Clock.currentTimeMillis, (now) =>
        Effect.timeoutOrElse(handling, {
          duration: Math.max(0, claimed.until - now),
          orElse: () =>
            Effect.die(
              new Error(
                `handle ran past its ${handleFor / 60_000} minutes; the provider's retry may run it again`,
              ),
            ),
        }),
      );

export const settle = (claimed: Claim | undefined, handled: boolean) =>
  claimed?._tag !== "Claimed"
    ? Effect.void
    : Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        if (!handled)
          return yield* sql`DELETE FROM apps_webhook_claims
            WHERE path = ${claimed.path} AND id = ${claimed.id} AND claim = ${claimed.claim}`;
        const settled = yield* sql`UPDATE apps_webhook_claims SET handled = 1
          WHERE path = ${claimed.path} AND id = ${claimed.id} AND claim = ${claimed.claim}
          RETURNING id`;
        if (settled.length === 1 && claimed.earlier !== undefined)
          yield* sql`UPDATE apps_webhook_claims SET handled = 1
            WHERE path = ${claimed.earlier} AND id = ${claimed.id} AND claim = ${byMembers}`;
      }).pipe(Effect.asVoid, Effect.orDie);
