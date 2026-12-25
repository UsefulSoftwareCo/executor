import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { createHmac } from "node:crypto";
import * as Accounts from "../src/Accounts.ts";
import * as Provider from "../src/Provider.ts";
import * as Testing from "../src/testing.ts";
import * as Webhooks from "../src/Webhooks.ts";
import * as Ledger from "../src/internal/delivery-ledger.ts";

export interface Sent {
  readonly account: string;
  readonly event: string;
}

export interface Handled extends Sent {
  readonly member: string;
  readonly token: string;
}

const Hooks = Provider.apiKey({ name: "Hooks", label: "API key", hosts: ["hooks.example"] });
const accountsOf = Accounts.declare({ user: { hooks: Provider.many(Hooks) } });

// external: Webhooks.make adds its link hooks to the module's one registry, so the app is made once and each run empties what it saw.
const hooks = new Map<string, { readonly path: string; readonly secret: string }>();
const handled: Array<Handled> = [];

const path = "/webhooks/repository";
const app = Webhooks.make({
  account: accountsOf.user.hooks,
  path,
  state: Schema.Struct({}),
  signature: Webhooks.hmacSha256({ header: "x-signature" }),
  id: ({ headers }) => headers["x-delivery"] ?? "",
  register: ({ account, callbackUrl, secret }) =>
    Effect.sync(() => {
      hooks.set(account.id, {
        path: new URL(callbackUrl).pathname,
        secret: Redacted.value(secret),
      });
      return {};
    }),
  unregister: () => Effect.void,
  handle: ({ account, delivery }) =>
    Effect.gen(function* () {
      const answer = yield* account.http.get("https://hooks.example/me");
      handled.push({
        member: account.userId ?? "",
        account: account.id,
        token: yield* answer.text,
        event: delivery.headers["x-delivery"] ?? "",
      });
    }),
});

/**
 * Links each account (`<member>/<name>`) to an app whose webhooks all cover one repository, sends
 * it the deliveries in order, and returns what the app's handler was run with, each answer, and what
 * a build from before members had their own claims would find for each event.
 */
export const deliverToMembers = (accounts: ReadonlyArray<string>, sent: ReadonlyArray<Sent>) => {
  hooks.clear();
  handled.length = 0;
  const http = HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response((request.headers["authorization"] ?? "").replace(/^Bearer /u, "")),
      ),
    ),
  );
  const slot = (account: string) => `hooks:${account.split("/")[0]}#${account}`;
  return Effect.runPromise(
    Effect.gen(function* () {
      const viewer = yield* Testing.make(app, {
        http,
        tokens: Object.fromEntries(
          accounts.map((account) => [slot(account), `token of ${account}`]),
        ),
        appUrl: "https://repository.example.com",
      });
      for (const account of accounts) yield* viewer.link(slot(account));
      const answers = yield* Effect.forEach(sent, ({ account, event }) => {
        const hook = hooks.get(account);
        if (hook === undefined) return Effect.die(new Error(`${account} has no webhook`));
        return Effect.map(
          viewer.fetch(hook.path, {
            init: {
              method: "POST",
              headers: {
                "content-length": "2",
                "x-signature": createHmac("sha256", hook.secret).update("{}").digest("hex"),
                "x-delivery": event,
              },
              body: "{}",
            },
          }),
          (response) => response.status,
        );
      });
      const events = [...new Set(sent.map(({ event }) => event))];
      const earlierBuild = yield* Effect.forEach(events, (event) =>
        Effect.map(Ledger.claim(path, event), (claimed) => claimed._tag),
      ).pipe(Effect.provideService(SqlClient.SqlClient, viewer.sql));
      return { handled: [...handled], answers, earlierBuild };
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
};
