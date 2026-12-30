import {
  AuthenticationUnavailable,
  McpUnauthorized,
  type McpAuthentication,
} from "@executor-js/hosted-server";
import { GrantId } from "@executor-js/mcp-auth";
import { traceHeaders, withRemoteSpan } from "@executor-js/telemetry";
import { RuntimeContext } from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import { Effect, Exit, Schema, Scope } from "effect";
import { McpBrowserGrantOutcome } from "../contracts/mcp-browser-grant.ts";
import { Api } from "./api-worker.ts";
import { servedRequest } from "./served-request.ts";

export type McpBrowserGrant = McpAuthentication["Service"]["browserGrant"];

const unavailable = (reason: string) =>
  Effect.logWarning(`MCP browser grant unavailable: ${reason}`).pipe(
    Effect.andThen(Effect.fail(new AuthenticationUnavailable())),
  );

export const remoteMcpBrowserGrant = Effect.gen(function* () {
  const api = yield* Cloudflare.Workers.bindWorker(Api);
  const environment = yield* Cloudflare.WorkerEnvironment;
  const grant: McpBrowserGrant = (headers, id) =>
    traceHeaders.pipe(
      Effect.flatMap((trace) =>
        api.mcpBrowserGrant(Array.from(headers), id, Object.fromEntries(Object.entries(trace))),
      ),
      Effect.provideService(Cloudflare.WorkerEnvironment, environment),
      Effect.flatMap(Schema.decodeUnknownEffect(McpBrowserGrantOutcome)),
      Effect.catchTags({
        RpcCallError: (error) => unavailable(error.message),
        SchemaError: () => unavailable("Api's answer has another shape"),
      }),
      Effect.flatMap((outcome) =>
        outcome._tag === "McpBrowserGranted"
          ? Effect.succeed(outcome.access)
          : Effect.fail(outcome),
      ),
      Effect.withSpan("auth.browserGrant"),
    );
  return grant;
});

export const mcpBrowserGrantRpc = (grant: McpBrowserGrant) => ({
  mcpBrowserGrant: (
    headers: ReadonlyArray<readonly [string, string]>,
    id: string,
    trace: Readonly<Record<string, string>>,
  ) =>
    Effect.gen(function* () {
      const call = yield* Scope.make();
      const execution = yield* Effect.serviceOption(Cloudflare.WorkerExecutionContext);
      const closeCall = () => {
        const closed = Scope.close(call, Exit.void);
        return execution._tag === "Some"
          ? execution.value.waitUntil(closed).pipe(Effect.provide(RuntimeContext.phantom))
          : closed;
      };
      return yield* Schema.decodeUnknownEffect(GrantId)(id).pipe(
        Effect.mapError(() => new McpUnauthorized()),
        Effect.flatMap((grantId) =>
          grant(new Headers(headers.map(([name, value]) => [name, value])), grantId),
        ),
        Effect.map((access) => ({ _tag: "McpBrowserGranted" as const, access })),
        Effect.catch((refusal) => Effect.succeed(refusal)),
        Effect.flatMap(Schema.encodeEffect(McpBrowserGrantOutcome)),
        Effect.orDie,
        withRemoteSpan(
          new Request("https://api.internal", { headers: trace }),
          "auth.browserGrant",
        ),
        servedRequest,
        Scope.provide(call),
        Effect.ensuring(closeCall()),
      );
    }),
});
