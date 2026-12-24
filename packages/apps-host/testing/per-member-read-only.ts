import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { makeExecutorStorage } from "@executor-js/sdk/core";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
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

/** How long the app's server says a member's listing may be kept: nothing, or one minute. */
export const lifetimes = Schema.Literals(["none", "one minute"]);

const bodyOf = async (request: Request) => {
  const text = await request.clone().text();
  return (text === "" ? {} : JSON.parse(text)) as {
    readonly id?: unknown;
    readonly method?: unknown;
  };
};

const answering =
  (served: (request: Request) => Promise<Response>, lifetime: typeof lifetimes.Type) =>
  async (request: Request, who: CallerIdentity | undefined) => {
    const body = await bodyOf(request);
    if (body.method === "tools/list" && who === undefined)
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        error: {
          code: -32001,
          message: "Listing this app's tools needs a member's account",
          data: { reason: "caller-required", prefix: null },
        },
      });
    const answer = await served(request);
    if (body.method !== "tools/list") return answer;
    // The server marks its one tool read-only, and says for how long the listing may be kept.
    const json = (await answer.json()) as { readonly result?: Record<string, unknown> };
    const tools = (json.result?.tools as Array<Record<string, unknown>> | undefined) ?? [];
    return Response.json(
      {
        ...json,
        result: {
          ...json.result,
          tools: tools.map((tool) => ({ ...tool, annotations: { readOnlyHint: true } })),
          ...(lifetime === "one minute" ? { ttlMs: 60_000 } : {}),
        },
      },
      { status: answer.status },
    );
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

/** The kind a member's call to the read-only `search` is answered with once its listing is an hour old. */
export const agedKind = (lifetime: typeof lifetimes.Type) =>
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
    const plane = yield* makeControlPlane({
      host: Effect.succeed(hostWith(answering((request) => served.handler(request), lifetime))),
      sql,
      toolSearch: storage.toolSearch,
      appUrl: () => Effect.succeed("https://app.example"),
      identity: (owner) => ({ user: { id: owner }, organization: { id: "organization" } }),
      background: (work) => work,
    });

    yield* plane.reconcile(app);
    const [active] = yield* readActive([app]);
    if (active === undefined) return { perMember: false, readOnly: null };
    yield* plane.memberList(active, caller);
    yield* sql`update apps_host_member_lists set listed_at = listed_at - interval '1 hour'
        where deployment = ${deployment}`;
    const tool = yield* plane.memberTool(active, caller, "search");
    return { perMember: active.per_member, readOnly: tool?.readOnly ?? null };
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
