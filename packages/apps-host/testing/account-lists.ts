import { Deferred, Effect, Fiber } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { StorageError, makeExecutorStorage, type Executor } from "@executor-js/sdk/core";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { makeBroker } from "../src/node/accounts.ts";
import { capabilityRoute } from "../src/node/capabilities.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

const app = "app_lists";
const owner = "organization:org_lists";
const account = "acc_lists";
const name = "ledger";
const label = "Ledger account";
const url = "https://dashboard.test/org/lists/apps/app_lists";

export const member = "user_here";
export const departed = "user_left";

export const listed = { ok: true, value: { accounts: [{ accountId: account, label }], url } };
export const noneListed = { ok: true, value: { accounts: [], url } };
export const unavailable = {
  ok: false,
  error: { reason: "Unavailable", message: "Executor could not read its saved data" },
};

type Read = "link" | "accounts" | "members";
type BeforeReads = { readonly [R in Read]?: Effect.Effect<void, StorageError> };

const pause = (ms: number) =>
  Effect.callback<void>((resume) => {
    const timer = setTimeout(() => resume(Effect.void), ms);
    return Effect.sync(() => clearTimeout(timer));
  });

const makeLists = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  yield* migrateAppsHost;
  yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
    values (${app}, 'code_lists', ${owner}, 'Lists', now(), 'lists')`;
  yield* sql`insert into executor_providers (id, definition) values ('prv_lists', '{}'::json)`;
  yield* sql`insert into executor_accounts
    (id, owner, provider, method, label, encrypted_credentials, created_at)
    values (${account}, ${owner}, 'prv_lists', 'key', ${label}, ''::bytea, now())`;
  for (const user of [member, departed])
    yield* sql`insert into apps_host_account_links
      (app, name, owner_kind, user_id, account, linked_by, label)
      values (${app}, ${name}, 'user', ${user}, ${account}, ${user}, ${label})`;

  const list = (user: string, before: BeforeReads = {}) => {
    const accounts = before.accounts;
    const broker = makeBroker({
      sql:
        accounts === undefined
          ? sql
          : new Proxy(sql, {
              apply: (target, self, args) =>
                Effect.andThen(accounts, Reflect.apply(target, self, args)),
            }),
      executor: {} as Executor,
      accountsUrl: () => Effect.as(before.link ?? Effect.void, url),
      members: (_, users) =>
        Effect.as(before.members ?? Effect.void, new Set(users.filter((each) => each === member))),
    });
    return capabilityRoute({ broker, settings: {}, events: {} } as unknown as Parameters<
      typeof capabilityRoute
    >[0]).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request(`http://control.invalid/apps/${app}/accounts/list`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name, owner: { kind: "user", userId: user } }),
          }),
        ),
      ),
      Effect.flatMap((response) =>
        response === undefined
          ? Effect.die(new Error("The route did not answer"))
          : Effect.promise((): Promise<unknown> => HttpServerResponse.toWeb(response).json()),
      ),
    );
  };

  const whileLinkIsHeld = Effect.gen(function* () {
    const reading = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const checked = yield* Deferred.make<void>();
    const answer = yield* Effect.forkChild(
      list(member, {
        link: Effect.andThen(Deferred.succeed(reading, undefined), Deferred.await(release)),
        members: Effect.asVoid(Deferred.succeed(checked, undefined)),
      }),
    );
    yield* Deferred.await(reading);
    const membersRead = yield* Effect.raceFirst(
      Effect.as(Deferred.await(checked), true),
      Effect.as(pause(5_000), false),
    );
    yield* Deferred.succeed(release, undefined);
    return { membersRead, answer: yield* Fiber.join(answer) };
  });

  const whenAllFail = (failing: ReadonlyArray<Read>) =>
    Effect.gen(function* () {
      const starting = new Set(failing);
      const started = yield* Deferred.make<void>();
      const fail = (read: Read) =>
        Effect.suspend(() => {
          starting.delete(read);
          return starting.size === 0 ? Deferred.succeed(started, undefined) : Effect.void;
        }).pipe(
          Effect.andThen(Deferred.await(started)),
          Effect.andThen(Effect.fail(new StorageError())),
          Effect.uninterruptible,
        );
      return yield* list(member, Object.fromEntries(failing.map((read) => [read, fail(read)])));
    });

  return { list, whileLinkIsHeld, whenAllFail };
});

export type AccountLists = Effect.Success<typeof makeLists>;

export const withAccountLists = <A, E>(body: (lists: AccountLists) => Effect.Effect<A, E>) =>
  Effect.flatMap(makeLists, body).pipe(
    Effect.provide([pgliteLayer(), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest]),
  );
