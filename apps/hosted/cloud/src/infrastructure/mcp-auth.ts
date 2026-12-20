import {
  McpAuthentication,
  recordCaller,
  type HostedOAuthOrigins,
  type UnknownApiKeys,
  describeMcpAccess,
  mcpBearerAccess,
} from "@executor-js/hosted-server";
import { Effect, Layer } from "effect";
import type { SqlClient } from "effect/sql";
import { legacyToolkitAccess } from "../implementation/v1-legacy-mcp.ts";
import { invocationSql } from "./invocation-database.ts";
import { remoteMcpBrowserGrant, type McpBrowserGrant } from "./mcp-browser-grant.ts";
import { cloudHosts } from "./stage.ts";

export type { McpBrowserGrant };

export const mcpAuthentication = (
  origins: HostedOAuthOrigins,
  browserGrant: McpBrowserGrant,
  withSql: <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) => Effect.Effect<A, E>,
  unknownKeys?: UnknownApiKeys,
) =>
  Layer.succeed(
    McpAuthentication,
    McpAuthentication.of({
      ...origins,
      authenticate: (headers, named, organization) =>
        withSql(
          mcpBearerAccess(origins, { headers, ...named, organization }, unknownKeys).pipe(
            Effect.flatMap((access) => legacyToolkitAccess(headers, access)),
          ),
        ).pipe(
          Effect.tap(({ access, userId }) => recordCaller(access.organization, userId)),
          Effect.withSpan("auth.authenticate"),
        ),
      browserGrant,
      describe: (access) => withSql(describeMcpAccess(access)),
    }),
  );

export const cloudMcpIdentity = Effect.gen(function* () {
  const hosts = yield* cloudHosts.pipe(Effect.orDie);
  return mcpAuthentication(
    { origin: hosts.browser, resourceOrigins: hosts.resourceOrigins, issuer: hosts.issuer },
    yield* remoteMcpBrowserGrant,
    yield* invocationSql,
  );
});
