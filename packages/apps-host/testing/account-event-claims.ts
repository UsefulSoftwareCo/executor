import { Effect, Layer } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SqlClient } from "effect/sql";
import { makeExecutorStorage } from "@executor-js/sdk/core";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import {
  beginUnlink,
  makeAccountEvents,
  recordEvent,
  unlinkBoundMs,
  type EventStart,
} from "../src/node/account-events.ts";
import { accountHookLimits } from "../src/contracts/limits.ts";
import type { AccountEventResult } from "../../apps-next/src/contract.ts";

const app = "app_claims";
const account = "acc_claims";
const name = "ledger";

export const shortestClaimMs = accountHookLimits.resultReserveMs + accountHookLimits.shortestHookMs;
export { unlinkBoundMs };

export const delivered: AccountEventResult = {
  ok: true,
  profile: { status: "ok", info: { externalId: "ext-1" } },
};
export const refused: AccountEventResult = {
  ok: false,
  error: { reason: "HookFailed", message: "a stale delivery failed" },
};
export const noClaim = "2000-01-01 00:00:00+00";

export interface EventRow {
  readonly state: string;
  readonly attempts: number;
  readonly claim: string | null;
  readonly later: boolean;
  readonly lastError: string | null;
}

const store = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  yield* storage.migrate;
  yield* migrateAppsHost.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  yield* sql`insert into executor_apps (id, code, repository, owner, name, active_deployment,
      copied_from, created_at, slug)
    values (${app}, 'code_claims', null, 'org_claims', 'Claims', null, null, now(), 'claims')`;

  const profiles: Array<string> = [];
  let duringProfile: Effect.Effect<unknown, unknown> | undefined;
  const events = makeAccountEvents({
    sql,
    retryAfterMs: [60_000],
    recordProfile: (_app, recorded) =>
      Effect.gen(function* () {
        profiles.push(recorded);
        const during = duringProfile;
        duringProfile = undefined;
        if (during !== undefined) yield* Effect.orDie(during);
      }),
  });

  const owner = (user: string) => ({ kind: "user" as const, userId: user });
  const link = (user: string) =>
    sql`insert into apps_host_account_links
        (app, name, owner_kind, user_id, account, linked_by, label)
      values (${app}, ${name}, 'user', ${user}, ${account}, ${user}, 'Ledger account')`;
  const linkedEvent = (user: string) =>
    Effect.andThen(
      link(user),
      recordEvent(sql, { app, kind: "linked", cause: "link", name, owner: owner(user), account }),
    );
  const unlinkEvent = (user: string) =>
    Effect.gen(function* () {
      yield* link(user);
      const id = yield* beginUnlink(sql, {
        app,
        name,
        owner: owner(user),
        account,
        cause: "unlink",
      });
      if (id === undefined) return yield* Effect.die(new Error("The link was not unlinking."));
      return id;
    });
  const row = (id: string) =>
    Effect.map(
      sql`select state, attempts, delivering_since::text as claim, next_at > now() as later,
          last_error from apps_host_account_events where id = ${id}`,
      (rows): EventRow => ({
        state: String(rows[0]?.["state"]),
        attempts: Number(rows[0]?.["attempts"]),
        claim: rows[0]?.["claim"] === null ? null : String(rows[0]?.["claim"]),
        later: rows[0]?.["later"] === true,
        lastError: rows[0]?.["last_error"] === null ? null : String(rows[0]?.["last_error"]),
      }),
    );
  const links = (user: string) =>
    Effect.map(
      sql`select state from apps_host_account_links where app = ${app} and user_id = ${user}`,
      (rows) => rows.map((each) => String(each["state"])),
    );
  const claimOf = (started: EventStart) => (started.deliver ? started.claim : noClaim);
  return {
    sql,
    events,
    profiles,
    duringNextProfile: (work: Effect.Effect<unknown, unknown>) => {
      duringProfile = work;
    },
    linkedEvent,
    unlinkEvent,
    row,
    links,
    claimOf,
    start: (id: string) => events.start(app, id),
    release: (id: string, claim: string) => events.release(app, id, claim),
    result: (id: string, outcome: AccountEventResult, claim: string) =>
      events.result(app, id, outcome, claim),
    due: Effect.map(events.due(app), (due) => due.events.map((event) => event.id)),
  };
});

export type ClaimStore = Effect.Success<typeof store>;

export const withClaimStore = <A, E>(body: (claims: ClaimStore) => Effect.Effect<A, E>) =>
  Effect.flatMap(store, body).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
