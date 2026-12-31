import { GrantId, type GrantPolicy } from "@executor-js/mcp-auth";
import {
  AccountId,
  AppId,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type EventRequest,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRepositories } from "@executor-js/sdk/testing";
import { Effect, Option, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { servedAppsDatabase } from "../../../../packages/apps-host/testing/served-apps.ts";
import { memoryBlobStore } from "../../../../packages/sdk/src/implementation/memory-blobs.ts";
import { localEventAuthority } from "../src/implementation/events.ts";
import type { LocalMcpOAuth } from "../src/implementation/mcp-oauth.ts";

export const work = AccountId.make("acc_work");
export const home = AccountId.make("acc_home");
const app = AppId.make("app_notes");
const event = "note.added";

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
} satisfies Record<string, GrantPolicy>;

const Challenge = Schema.fromJsonString(Schema.Struct({ challenge: Schema.String }));

export const recipientsOf = (accounts: readonly AccountId[]) =>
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
    for (const [index] of names.entries())
      yield* executor.events.subscribe({
        key: {
          principal: `grant_${index}`,
          callbackUrl: `https://agent.example/${index}`,
          name: `notes.${event}`,
          arguments: {},
        },
        target: { app, event },
        subject: "local",
        secret: Redacted.make(`whsec_${Buffer.alloc(32, 7).toString("base64")}`),
      });
    yield* executor.events.record({
      app,
      accounts,
      events: [
        { name: event, id: "note-1", occurredAt: 0, data: {}, filters: {}, account: null },
      ] as never,
    });
    yield* executor.events.deliver({ maxDeliveries: names.length });
    return received.sort();
  }).pipe(Effect.scoped, Effect.provide(servedAppsDatabase));
