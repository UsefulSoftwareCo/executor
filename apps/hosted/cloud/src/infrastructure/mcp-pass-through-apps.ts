import { appsHostPassThrough } from "@executor-js/apps-host/portable";
import { hostedMcpPassThrough, mcpAppProtectedResource } from "@executor-js/hosted-server";
import { appMcpPath } from "@executor-js/mcp-auth/grants";
import type { Executor } from "@executor-js/sdk/core";
import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";
import type { SqlClient } from "effect/sql";
import { withAccount } from "./product-services-apps.ts";
import { passWithCaller } from "./mcp-pass-through-caller.ts";

const protectedResourcePrefix = "/.well-known/oauth-protected-resource/mcp/apps/";

export const cloudMcpPassThrough = <E1, E2>(services: {
  readonly sdk: Effect.Effect<Executor, E1>;
  readonly sql: Effect.Effect<SqlClient.SqlClient, E2>;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const pathname = new URL(request.url, "http://executor.internal").pathname;
    if (pathname.startsWith(protectedResourcePrefix)) return yield* mcpAppProtectedResource;
    if (appMcpPath(pathname) === undefined) return undefined;
    const pass = appsHostPassThrough(yield* services.sdk.pipe(Effect.orDie));
    const sql = yield* services.sql.pipe(Effect.orDie);
    return yield* hostedMcpPassThrough(({ app, access, request: web, allows, admit, events }) =>
      passWithCaller(
        withAccount(sql, {
          user: { id: access.userId },
          organization: { id: access.access.organization },
          role: access.access.role,
        }),
        (caller) =>
          pass({
            owner: access.access.owner,
            slug: app,
            request: web,
            caller,
            allows,
            admit,
            events,
          }),
      ),
    );
  });
