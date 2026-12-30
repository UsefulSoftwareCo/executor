import { hydratedResult, requestKey } from "@executor-js/ui/contracts/http";
import { settles } from "@executor-js/ui/hooks/settle";
import { BrowserAtoms } from "./telemetry.ts";
import { Effect, Schema } from "effect";
import { Atom } from "effect/reactivity";
import type { GrantSettings, ResourceOrigins } from "@executor-js/mcp-auth/grants";
import { DeviceDecision, DeviceRequestView } from "@executor-js/mcp-auth/device";
import { authCallOptions, type AuthCallOptions } from "./auth.ts";
import { mcpAuthorization, mcpForbiddenMessage } from "./auth-client.ts";

export const resourceOriginsAtom = Atom.make<ResourceOrigins | null>(null).pipe(
  Atom.serializable({
    key: "hosted:resource-origins",
    schema: Schema.NullOr(
      Schema.Struct({
        mcp: Schema.NonEmptyArray(Schema.String),
        api: Schema.NonEmptyArray(Schema.String),
        legacyMcp: Schema.optional(Schema.String),
      }),
    ),
  }),
  Atom.keepAlive,
);

export class McpConnectionFailed extends Schema.TaggedError<McpConnectionFailed>()(
  "McpConnectionFailed",
  { message: Schema.String },
) {}

type RequestError = { status: number; code?: string | undefined };

const request = <A>(
  operation: string,
  run: (
    options: AuthCallOptions,
  ) => Promise<{ data: A; error: null } | { data: null; error: RequestError }>,
) =>
  Effect.flatMap(authCallOptions, (options) =>
    Effect.tryPromise({
      try: () => run(options),
      catch: () => new McpConnectionFailed({ message: "Cannot reach Executor. Try again." }),
    }),
  ).pipe(
    Effect.flatMap((result) =>
      result.error === null && result.data !== null
        ? Effect.succeed(result.data)
        : Effect.fail(
            new McpConnectionFailed({
              message:
                result.error?.status === 403
                  ? mcpForbiddenMessage(result.error.code)
                  : "This connection request could not be completed. Start again from your MCP client.",
            }),
          ),
    ),
    Effect.withSpan(`ui.mcp.${operation}`),
  );

const McpClient = Schema.Struct({ client_name: Schema.optional(Schema.String) });

export const mcpClientAtom = Atom.family((clientId: string) =>
  settles(
    BrowserAtoms.atom(
      request("client", (options) => mcpAuthorization(options).client(clientId)).pipe(
        Effect.flatMap((client) =>
          Schema.decodeUnknownEffect(McpClient)(client).pipe(
            Effect.mapError(
              () =>
                new McpConnectionFailed({
                  message:
                    "This connection request could not be completed. Start again from your MCP client.",
                }),
            ),
          ),
        ),
      ),
    ),
  ).pipe(
    hydratedResult({
      key: `hosted:mcp-client:${requestKey({ clientId })}`,
      success: McpClient,
      error: McpConnectionFailed,
    }),
  ),
);

export const mcpConsentAtom = BrowserAtoms.fn(
  (input: {
    accept: boolean;
    organization: string | undefined;
    settings: GrantSettings | undefined;
    query: string;
  }) => request("consent", (options) => mcpAuthorization(options).consent(input)),
);

const deviceCall = <A>(
  operation: string,
  run: (
    options: AuthCallOptions,
  ) => Promise<{ data: unknown; error: null } | { data: null; error: RequestError }>,
  schema: Schema.Decoder<A>,
) =>
  Effect.flatMap(authCallOptions, (options) =>
    Effect.tryPromise({
      try: () => run(options),
      catch: () => new McpConnectionFailed({ message: "Cannot reach Executor. Try again." }),
    }),
  ).pipe(
    Effect.flatMap((result) =>
      result.error === null
        ? Schema.decodeUnknownEffect(schema)(result.data).pipe(
            Effect.mapError(
              () => new McpConnectionFailed({ message: "Something went wrong. Try again." }),
            ),
          )
        : Effect.fail(
            new McpConnectionFailed({
              message:
                result.error.status === 404
                  ? "This code is not valid or has expired. Check the code your device shows, or start signing in again there."
                  : result.error.status === 409
                    ? "This code was already used. Start signing in again on your device."
                    : result.error.status === 403
                      ? mcpForbiddenMessage(result.error.code)
                      : result.error.status === 429
                        ? "Too many attempts. Wait a minute and try again."
                        : "This request could not be completed. Try again.",
            }),
          ),
    ),
    Effect.withSpan(`ui.device.${operation}`),
  );

export const deviceRequestAtom = Atom.family((userCode: string) =>
  settles(
    BrowserAtoms.atom(
      deviceCall(
        "request",
        (options) => mcpAuthorization(options).deviceRequest(userCode),
        DeviceRequestView,
      ),
    ),
  ).pipe(
    hydratedResult({
      key: `hosted:device-request:${requestKey({ userCode })}`,
      success: DeviceRequestView,
      error: McpConnectionFailed,
    }),
  ),
);

export const deviceDecisionAtom = BrowserAtoms.fn(
  (input: {
    userCode: string;
    accept: boolean;
    organization: string | undefined;
    settings: GrantSettings | undefined;
  }) =>
    deviceCall(
      "decide",
      (options) => mcpAuthorization(options).decideDevice(input),
      DeviceDecision,
    ),
);
