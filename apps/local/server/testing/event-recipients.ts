import { createHmac } from "node:crypto";
import { GrantId, grantPins, type GrantPolicy } from "@executor-js/mcp-auth";
import {
  AccountId,
  AppId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type EventRequest,
  type EventSubscriptionId,
  type Executor,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Clock, Effect, Option, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { servedAppsDatabase } from "../../../../packages/apps-host/testing/served-apps.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { localEventAuthority } from "../src/implementation/events.ts";
import type { LocalMcpOAuth } from "../src/implementation/mcp-oauth.ts";

export const work = AccountId.make("acc_work");
export const home = AccountId.make("acc_home");
const app = AppId.make("app_notes");
const event = "note.added";
const relayedEvent = "note.relayed";

type Target = NonNullable<
  Extract<GrantPolicy, { kind: "tools" }>["apps"][number]["targets"]
>[number];

const entries = (each: ReadonlyArray<readonly Target[] | undefined>): GrantPolicy => ({
  kind: "tools",
  apps: each.map((targets) => ({
    app,
    tools: { kind: "all" },
    ...(targets === undefined ? {} : { targets }),
  })),
  approval: "client",
});
const running = (targets?: readonly Target[]) => entries([targets]);

export const clients = {
  everything: { kind: "all" },
  "the whole app": running(),
  "the app itself": running([{ kind: "app" }]),
  "the app itself and work": running([{ kind: "app" }, { kind: "account", id: work }]),
  work: running([{ kind: "account", id: work }]),
  home: running([{ kind: "account", id: home }]),
  "work and home": running([
    { kind: "account", id: work },
    { kind: "account", id: home },
  ]),
  "work, and home apart": entries([
    [{ kind: "account", id: work }],
    [{ kind: "account", id: home }],
  ]),
  "work, events only": {
    kind: "tools",
    apps: [
      {
        app,
        tools: { kind: "selected", names: [] },
        targets: [{ kind: "account", id: work }],
      },
    ],
    approval: "client",
  },
} satisfies Record<string, GrantPolicy>;

const Challenge = Schema.fromJsonString(Schema.Struct({ challenge: Schema.String }));

interface Subscription {
  readonly executor: Executor;
  readonly id: EventSubscriptionId;
  readonly relaySecret: Redacted.Redacted<string>;
}
type Subscribed = ReadonlyMap<string, Subscription>;
type Subscribe = (
  client: string,
  accounts: readonly AccountId[] | undefined,
  secret?: number,
) => Effect.Effect<Subscription, EventError>;
type EventError = Effect.Error<ReturnType<Executor["events"]["subscribe" | "relay" | "record"]>>;

const recipients = (
  relayed: ((client: string) => readonly AccountId[]) | undefined,
  announce: (
    executor: Executor,
    subscribed: Subscribed,
    subscribe: Subscribe,
  ) => Effect.Effect<void, EventError>,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    const received: Array<string> = [];
    const grants = new Map<string, GrantPolicy>(
      Object.entries(clients).map(([, policy], index) => [`grant_${index}`, policy] as const),
    );
    const names = Object.keys(clients);
    const oauth = {
      grant: (id: GrantId) =>
        Effect.succeed(
          Option.map(Option.fromNullishOr(grants.get(id)), (policy) => ({ grant: { policy } })),
        ),
    } as unknown as LocalMcpOAuth;
    const executor = yield* createExecutor({
      database: storage,
      secret: Redacted.make("0".repeat(64)),
      git: memoryRepositories(),
      markdown: markdownRefusals,
      blobs: memoryBlobStore(),
      runtime: runtimeAdapter({} as never),
      events: {
        sender: {
          send: (request: EventRequest) =>
            Effect.sync(() => {
              const verification = Schema.decodeUnknownOption(Challenge)(request.body);
              if (Option.isSome(verification))
                return { status: 200, body: JSON.stringify(verification.value) };
              received.push(names[Number(new URL(request.url).pathname.slice(1))] ?? "");
              return { status: 200, body: "" };
            }),
        },
        authorize: localEventAuthority(Effect.succeed(oauth)),
        newFormatDeclared: () =>
          Effect.succeed({
            [event]: { description: "A note was added.", payload: {}, filters: {} },
          }),
      },
    } as never);
    yield* sql`insert into executor_apps (id, code, owner, name, created_at, slug)
      values (${app}, 'code_notes', 'local', 'Notes', now(), 'notes')`;
    const subscribe: Subscribe = (client, accounts, byte = 7) =>
      Effect.gen(function* () {
        const index = names.indexOf(client);
        const secret = Redacted.make(`whsec_${Buffer.alloc(32, byte).toString("base64")}`);
        const name = accounts === undefined ? event : relayedEvent;
        const { id } = yield* executor.events.subscribe({
          key: {
            principal: `grant_${index}`,
            callbackUrl: `https://agent.example/${index}`,
            name: `notes.${name}`,
            arguments: {},
          },
          target: { app, event: name },
          subject: "local",
          secret,
          ...(accounts === undefined ? {} : { relayed: { filters: {}, accounts } }),
        });
        return {
          executor,
          id,
          relaySecret: yield* executor.events.relaySecret({ id, secret, accounts }),
        };
      });
    const subscribed = new Map<string, Subscription>();
    for (const client of names) subscribed.set(client, yield* subscribe(client, relayed?.(client)));
    yield* announce(executor, subscribed, subscribe);
    yield* executor.events.deliver({ maxDeliveries: names.length });
    return received.sort();
  }).pipe(Effect.scoped, Effect.provide(servedAppsDatabase));

export const recipientsOf = (accounts: readonly AccountId[]) =>
  recipients(undefined, (executor) =>
    executor.events.record({
      app,
      accounts,
      events: [
        { name: event, id: "note-1", occurredAt: 0, data: {}, filters: {}, account: null },
      ] as never,
    }),
  );

const signed = (secret: Redacted.Redacted<string>, now: number) => {
  const body = JSON.stringify({ eventId: "note-1", data: {} });
  const stamp = String(Math.floor(now / 1000));
  const key = Buffer.from(Redacted.value(secret).replace("whsec_", ""), "base64");
  const signature = createHmac("sha256", key).update(`msg_1.${stamp}.${body}`).digest("base64");
  return {
    body,
    headers: {
      "webhook-id": "msg_1",
      "webhook-timestamp": stamp,
      "webhook-signature": `v1,${signature}`,
    },
  };
};

export const accountsFor = (client: string) => {
  const policy = Object.entries<GrantPolicy>(clients).find(([name]) => name === client)?.[1];
  const pins =
    policy === undefined
      ? undefined
      : grantPins({ id: client, policy }, app, { event: relayedEvent });
  return (pins?.accounts ?? []).map((account) => AccountId.make(account));
};

export const relayedRecipientsOf = (accountsOf: (client: string) => readonly AccountId[]) =>
  recipients(accountsOf, (executor, subscribed) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      for (const { id, relaySecret } of subscribed.values())
        yield* executor.events.relay({ subscription: id, ...signed(relaySecret, now) });
    }),
  );

export const relaysAcrossRenewals = (
  renewals: ReadonlyArray<{ readonly accounts: readonly AccountId[]; readonly secret?: number }>,
) =>
  Effect.gen(function* () {
    const taken: Array<ReadonlyArray<string>> = [];
    const received = yield* recipients(undefined, (_executor, _subscribed, subscribe) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const relaySecrets: Array<Redacted.Redacted<string>> = [];
        for (const { accounts, secret } of renewals) {
          const { executor, id, relaySecret } = yield* subscribe("everything", accounts, secret);
          relaySecrets.push(relaySecret);
          taken.push(
            yield* Effect.forEach(relaySecrets, (each) =>
              executor.events.relay({ subscription: id, ...signed(each, now) }).pipe(
                Effect.map(({ kind }) => kind as string),
                Effect.catchTag("EventRelayRefused", ({ reason }) => Effect.succeed(reason)),
              ),
            ),
          );
        }
      }),
    );
    return { taken, delivered: received.length };
  });
