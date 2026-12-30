import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { makeExecutorStorage } from "@executor-js/sdk/core";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import type { AppDescription } from "../../apps-next/src/contract.ts";
import { makeControlPlane } from "../src/node/control-plane.ts";
import type { AppsHost } from "../src/node/host-client.ts";
import { readActive, readAppIcons } from "../src/node/storage.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";

const app = "app_icons";
const deployment = "dpl_icons";
const build = "build_icons";

const Greet = Tool.make("greet", {
  description: "Greets the caller",
  parameters: Schema.Struct({ name: Schema.String }),
  success: Schema.String,
});

const Greeter = Toolkit.make(Greet);

const svgOf = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="${fill}"/></svg>`;

const declaredIcons = [
  { svg: svgOf("#123456"), theme: "light" as const },
  { svg: svgOf("#abcdef"), theme: "dark" as const },
].map(({ svg, theme }) => ({
  svg,
  icon: {
    src: `data:image/svg+xml;base64,${btoa(svg)}`,
    mimeType: "image/svg+xml",
    sizes: ["any"],
    theme,
  },
}));

const appMcp = McpServer.toolkit(Greeter).pipe(
  Layer.provide(Greeter.toLayer({ greet: ({ name }) => Effect.succeed(`hello ${name}`) })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "remote",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      icons: declaredIcons.map(({ icon }) => icon),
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

export const listings = Schema.Literals(["per member", "to anyone"]);

const answering =
  (served: (request: Request) => Promise<Response>, listing: typeof listings.Type) =>
  async (request: Request) => {
    const body = (await request.clone().json()) as { readonly id?: unknown; method?: unknown };
    if (listing === "per member" && body.method === "tools/list")
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        error: {
          code: -32001,
          message: "Listing this app's tools needs a member's account",
          data: { reason: "caller-required", prefix: null },
        },
      });
    return served(request);
  };

const hostWith = (send: (request: Request) => Promise<Response>) =>
  ({
    fetchFor: () => (input: RequestInfo | URL, init?: RequestInit) =>
      send(new Request(input, init)),
    records: () => Effect.succeed({ ok: true, value: undefined }),
    running: () => Effect.succeed({ build, description }),
    deployed: () => Effect.void,
    icon: (src: string) =>
      Effect.succeed(
        src.startsWith("data:image/svg+xml;base64,")
          ? {
              ok: true as const,
              mimeType: "image/svg+xml",
              base64: src.slice("data:image/svg+xml;base64,".length),
            }
          : { ok: false as const, reason: "not a data URL" },
      ),
  }) as unknown as AppsHost;

const sha256Hex = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) =>
      [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

export const activated = (listing: typeof listings.Type) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const storage = yield* makeExecutorStorage({ provider: "postgresql" });
    yield* storage.migrate;
    yield* migrateAppsHost;
    yield* sql`insert into executor_apps (id, code, repository, owner, name, active_deployment,
          copied_from, created_at, slug)
        values (${app}, 'code_icons', null, 'org_icons', 'Remote', null, null, now(), 'remote')`;
    yield* sql`insert into apps_host_deployments (id, app, owner, build, description, tools,
          skills, status)
        values (${deployment}, ${app}, 'org_icons', ${build}, ${JSON.stringify(description)}::jsonb,
          '[]'::jsonb, '[]'::jsonb, 'pending')`;
    const served = yield* Effect.acquireRelease(
      Effect.sync(() => HttpRouter.toWebHandler(appMcp, { disableLogger: true })),
      (handler) => Effect.promise(() => handler.dispose()),
    );
    const plane = yield* makeControlPlane({
      host: Effect.succeed(hostWith(answering((request) => served.handler(request), listing))),
      sql,
      toolSearch: storage.toolSearch,
      appUrl: () => Effect.succeed("https://app.example"),
      identity: (owner) => ({ user: { id: owner }, organization: { id: "organization" } }),
      background: (work) => work,
    });

    yield* plane.reconcile(app);

    const [active] = yield* readActive([app]);
    const stored = yield* readAppIcons([deployment]);
    const declared = yield* Effect.forEach(declaredIcons, ({ svg, icon }) =>
      Effect.map(sha256Hex(svg), (hash) => ({ hash, theme: icon.theme })),
    );
    return {
      activated: active?.id === deployment,
      perMember: active?.per_member,
      appIcons: stored.get(deployment),
      declared,
    };
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
  );
