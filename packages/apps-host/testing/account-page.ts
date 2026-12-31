import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { makeExecutorStorage } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import type { PagesPerson } from "../src/contracts/pages-access.ts";
import { pagesPrefix, pagesRoutes } from "../src/node/pages.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

const app = "app_page";
const owner = "local";
const person = "user_page";
const name = "ledger";

const description = {
  accounts: [
    {
      name,
      owner: "user",
      many: true,
      provider: { name: "Ledger", checked: true, auth: { key: { type: "secrets", label: "Key" } } },
    },
  ],
};

const Page = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      links: Schema.Array(
        Schema.Struct({
          account: Schema.String,
          check: Schema.NullOr(
            Schema.Struct({
              status: Schema.String,
              kind: Schema.NullOr(Schema.String),
              message: Schema.NullOr(Schema.String),
            }),
          ),
        }),
      ),
    }),
  ),
});

const expectOk = (answer: Response) => {
  if (!answer.ok) throw new Error(`The page answered ${answer.status}`);
};

export const checksOnAPage = (
  accounts: ReadonlyArray<string>,
  guardedAccounts: NonNullable<PagesPerson["guardedAccounts"]> = () => Effect.succeed(new Map()),
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* migrateAppsHost;
    yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
      values (${app}, 'code_page', ${owner}, 'Page', now(), 'page')`;
    yield* sql`insert into apps_host_deployments
      (id, app, owner, build, description, tools, skills)
      values ('dpl_page', ${app}, ${owner}, 'bld_any', ${JSON.stringify(description)}::jsonb,
        '[]'::jsonb, '[]'::jsonb)`;
    yield* sql`insert into apps_host_active (app, deployment) values (${app}, 'dpl_page')`;
    yield* sql`insert into executor_providers (id, definition) values ('prv_page', '{}'::json)`;
    for (const account of accounts) {
      yield* sql`insert into executor_accounts
        (id, owner, provider, method, label, encrypted_credentials, created_at)
        values (${account}, ${owner}, 'prv_page', 'key', ${account}, ''::bytea, now())`;
      yield* sql`insert into apps_host_account_links
        (app, name, owner_kind, user_id, account, linked_by, label)
        values (${app}, ${name}, 'user', ${person}, ${account}, ${person}, ${account})`;
      yield* sql`insert into apps_host_account_checks
        (app, account, generation, status, health, health_checked_at)
        values (${app}, ${account}, 1, 'ok', 'ok', now() - interval '1 hour')`;
    }

    const checked: Array<string> = [];
    const options = {
      sql,
      broker: {
        heldByMembers: (_owner: unknown, links: unknown) => Effect.succeed(links),
        claimCheck: () => Effect.succeed(true),
        linkRef: (_app: unknown, accountId: string) =>
          Effect.succeed({ name, owner: { kind: "user", userId: person }, accountId }),
        recordProfile: () => Effect.succeed({ status: "healthy" }),
      },
      events: { reap: () => Effect.void, failures: () => Effect.succeed([]) },
      links: { requirement: () => Effect.succeed(null) },
      host: Effect.succeed({
        readProfile: (_app: unknown, ref: { readonly accountId: string }) =>
          Effect.sync(() => {
            checked.push(ref.accountId);
            return { ok: true, value: {} };
          }),
      }),
      access: () =>
        Effect.succeed({
          userId: person,
          seesEveryMember: true,
          usableAccounts: () => Effect.succeed(new Set<string>()),
          guardedAccounts,
        }),
      background: (work: Effect.Effect<void>) => work,
    } as unknown as Parameters<typeof pagesRoutes>[0];
    const routes = yield* Effect.acquireRelease(
      Effect.sync(() => HttpRouter.toWebHandler(pagesRoutes(options), { disableLogger: true })),
      (web) => Effect.promise(() => web.dispose()),
    );
    const send = (path: string, init?: RequestInit) =>
      Effect.gen(function* () {
        const answer = yield* Effect.promise(() =>
          routes.handler(new Request(`http://pages.test${pagesPrefix}/${app}${path}`, init)),
        );
        expectOk(answer);
        return {
          body: yield* Effect.promise(() => answer.json()),
          checked: checked.splice(0).toSorted(),
        };
      });
    const shown = Effect.gen(function* () {
      const answer = yield* send("/accounts");
      const page = yield* Schema.decodeUnknownEffect(Page)(answer.body);
      return {
        checked: answer.checked,
        states: Object.fromEntries(
          page.accounts.flatMap(({ links }) => links.map(({ account, check }) => [account, check])),
        ),
      };
    });
    return {
      ...(yield* shown),
      later: yield* shown,
      asked: yield* Effect.forEach(accounts, (account) =>
        Effect.map(
          send(`/accounts/${name}/check`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ account }),
          }),
          (answer) => answer.checked,
        ),
      ),
    };
  }).pipe(
    Effect.scoped,
    Effect.provide([pgliteLayer(), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest]),
  );
