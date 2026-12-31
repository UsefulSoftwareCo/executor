import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { makeExecutorStorage } from "@executor-js/sdk/core";
import { Effect, Fiber, Layer, Queue, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import type { AppDescription, CallerIdentity } from "../../apps-next/src/contract.ts";
import { makeControlPlane } from "../src/node/control-plane.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { readActive } from "../src/node/storage.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

const app = "app_read_only";
const deployment = "dpl_read_only";
const build = "build_read_only";
const caller: CallerIdentity = { user: { id: "member" }, organization: { id: "org_read_only" } };

const Search = Tool.make("search", {
  description: "Reads traces",
  parameters: Schema.Struct({ limit: Schema.Number }),
  success: Schema.String,
});

const Searching = Toolkit.make(Search);

const appMcp = McpServer.toolkit(Searching).pipe(
  Layer.provide(Searching.toLayer({ search: ({ limit }) => Effect.succeed(`${limit} traces`) })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "remote",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const description: AppDescription = {
  contractVersion: 2,
  appsVersion: "2.0.0-next.4",
  effectVersion: "4.1.4",
  mcp: { path: "/mcp", name: "remote", version: "1.0.0", instructions: null },
  accounts: [],
  settings: [],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
  http: { firstResponseMs: null },
};

const bodyOf = async (request: Request) => {
  const text = await request.clone().text();
  return (text === "" ? {} : JSON.parse(text)) as {
    readonly id?: unknown;
    readonly method?: unknown;
  };
};

type Mark =
  | "only reads"
  | "makes changes"
  | "no answer"
  | "never answers"
  | "only reads, but the account changes";

export interface AgedListing {
  readonly lifetimeMs: number | undefined;
  readonly before: Mark;
  readonly now: Mark;
}

const answering =
  (
    served: (request: Request) => Promise<Response>,
    server: {
      lifetimeMs: number | undefined;
      mark: Mark;
      listings: number;
      readonly open: Set<(answer: Response) => void>;
      asked: () => void;
      readonly changeAccount: () => Promise<void>;
    },
  ) =>
  async (request: Request, who: CallerIdentity | undefined) => {
    const body = await bodyOf(request);
    if (body.method !== "tools/list") return served(request);
    if (who === undefined)
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        error: {
          code: -32001,
          message: "Listing this app's tools needs a member's account",
          data: { reason: "caller-required", prefix: null },
        },
      });
    server.listings += 1;
    if (server.mark === "never answers")
      return new Promise<Response>((resolve, reject) => {
        server.open.add(resolve);
        request.signal.addEventListener("abort", () => {
          server.open.delete(resolve);
          reject(request.signal.reason);
        });
        server.asked();
      });
    if (server.mark === "no answer") return new Response(null, { status: 503 });
    if (server.mark === "only reads, but the account changes") await server.changeAccount();
    const readOnlyHint = server.mark !== "makes changes";
    const answer = await served(request);
    const json = (await answer.json()) as { readonly result?: Record<string, unknown> };
    const tools = (json.result?.tools as Array<Record<string, unknown>> | undefined) ?? [];
    return Response.json({
      ...json,
      result: {
        ...json.result,
        tools: tools.map((tool) => ({ ...tool, annotations: { readOnlyHint } })),
        ...(server.lifetimeMs === undefined ? {} : { ttlMs: server.lifetimeMs }),
      },
    });
  };

const hostWith = (send: (request: Request, who: CallerIdentity | undefined) => Promise<Response>) =>
  ({
    fetchFor:
      (_app: string, who: CallerIdentity | undefined) =>
      (input: RequestInfo | URL, init?: RequestInit) =>
        send(new Request(input, init), who),
    records: () => Effect.succeed({ ok: true, value: undefined }),
    running: () => Effect.succeed({ build, description }),
    deployed: () => Effect.void,
  }) as unknown as AppsHost;

export const callsOnAgedListings = (cases: ReadonlyArray<AgedListing>, calls: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* migrateAppsHost;
    yield* sql`insert into executor_apps (id, code, repository, owner, name, active_deployment,
          copied_from, created_at, slug)
        values (${app}, 'code_read_only', null, 'org_read_only', 'Remote', null, null, now(), 'remote')`;
    yield* sql`insert into apps_host_deployments (id, app, owner, build, description, tools,
          skills, status)
        values (${deployment}, ${app}, 'org_read_only', ${build}, ${JSON.stringify(description)}::jsonb,
          '[]'::jsonb, '[]'::jsonb, 'pending')`;
    const served = yield* Effect.acquireRelease(
      Effect.sync(() => HttpRouter.toWebHandler(appMcp, { disableLogger: true })),
      (handler) => Effect.promise(() => handler.dispose()),
    );
    yield* sql`insert into executor_providers (id, definition)
        values ('prv_read_only', '{}'::json)`;
    const link = (account: string) =>
      Effect.gen(function* () {
        yield* sql`insert into executor_accounts
          (id, owner, provider, method, label, encrypted_credentials, created_at)
          values (${account}, 'org_read_only', 'prv_read_only', 'key', ${account}, ''::bytea, now())
          on conflict do nothing`;
        yield* sql`delete from apps_host_account_links where app = ${app}`;
        yield* sql`insert into apps_host_account_links
          (app, name, owner_kind, user_id, account, linked_by, label)
          values (${app}, 'service', 'user', ${caller.user.id}, ${account}, ${caller.user.id},
            ${account})`;
      });
    const context = yield* Effect.context<never>();
    const server: Parameters<typeof answering>[1] = {
      changeAccount: () => Effect.runPromiseWith(context)(Effect.orDie(link("acc_second"))),
      lifetimeMs: undefined,
      mark: "only reads",
      listings: 0,
      open: new Set(),
      asked: () => {},
    };
    const plane = yield* makeControlPlane({
      host: Effect.succeed(hostWith(answering((request) => served.handler(request), server))),
      sql,
      toolSearch: storage.toolSearch,
      appUrl: () => Effect.succeed("https://app.example"),
      identity: (owner) => ({ user: { id: owner }, organization: { id: "organization" } }),
    });
    yield* plane.reconcile(app);
    const [active] = yield* readActive([app]);
    if (active === undefined) return yield* Effect.die("the app was not deployed");
    const readOnly = Effect.map(
      plane.memberTool(active, caller, "search"),
      (tool) => tool?.readOnly === true,
    );
    return yield* Effect.forEach(cases, ({ lifetimeMs, before, now }) =>
      Effect.gen(function* () {
        yield* sql`delete from apps_host_member_lists where deployment = ${deployment}`;
        yield* link("acc_first");
        server.lifetimeMs = lifetimeMs;
        server.mark = before;
        yield* plane.memberList(active, caller);
        const fresh = yield* readOnly;
        yield* sql`update apps_host_member_lists set listed_at = listed_at - interval '1 hour'
            where deployment = ${deployment}`;
        server.mark = now;
        server.listings = 0;
        const asked = yield* Queue.unbounded<void>();
        server.asked = () => Queue.offerUnsafe(asked, undefined);
        const calling = yield* Effect.forkChild(
          Effect.all(
            Array.from({ length: calls }, () => readOnly),
            { concurrency: "unbounded" },
          ),
        );
        if (now === "never answers") {
          const askedOrDone = Effect.raceFirst(Queue.take(asked), Fiber.join(calling));
          yield* askedOrDone;
          yield* Effect.forkChild(Effect.exit(plane.memberList(active, caller)));
          yield* askedOrDone;
          yield* TestClock.adjust("10 seconds");
        }
        const aged = yield* Fiber.join(calling);
        const stillListing = server.open.size;
        const { listings } = server;
        server.mark = "no answer";
        for (const answer of server.open) answer(new Response(null, { status: 503 }));
        server.open.clear();
        yield* Effect.exit(plane.memberList(active, caller));
        return { perMember: active.per_member, fresh, aged, listings, stillListing };
      }),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
