import { createServer } from "node:http";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { Deferred, Effect, Redacted, Ref } from "effect";
import type { FileSystem, Path, Scope } from "effect";
import {
  JourneyStepFailed,
  journeyDefaults,
  type McpDriver,
  type OAuthAgent,
  type OAuthAgentReturn,
  type OAuthAgentToken,
} from "../contracts/journey.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";
import { openAgent } from "./agent.ts";
import type { StandInExchange } from "./fixed-server.ts";
import { freshConnectionFetch } from "./fresh-connections.ts";
import type { Normaliser } from "./normalise.ts";

const failed = (step: string, detail: string) =>
  new JourneyStepFailed({ surface: "mcp", step, detail });

const promise = <A>(step: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) => failed(step, error instanceof Error ? error.message : String(error)),
  }).pipe(
    Effect.timeoutOrElse({
      duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
      orElse: () =>
        Effect.fail(
          failed(step, `no answer within ${scaledText(journeyDefaults.stepWithinSeconds)}`),
        ),
    }),
  );

const returnedPage = `<!doctype html><html lang="en"><head><title>Journey agent</title></head><body><main><h1>Back in the journey's agent</h1><p>The agent received Executor's answer. You can close this page.</p></main></body></html>`;

export const openOAuthAgent = (options: {
  readonly mcpUrl: string;
  readonly directory: string;
  readonly normaliser: Normaliser;
}): Effect.Effect<
  OAuthAgent & { readonly exchanges: Effect.Effect<ReadonlyArray<StandInExchange>> },
  JourneyStepFailed,
  Scope.Scope | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const exchanges = yield* Ref.make<ReadonlyArray<StandInExchange>>([]);
    const record = (exchange: StandInExchange) =>
      Effect.runSync(Ref.update(exchanges, (all) => [...all, exchange]));
    const returned = yield* Deferred.make<OAuthAgentReturn>();
    const server = yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>, JourneyStepFailed>((resume) => {
        const opened = createServer((request, response) => {
          const url = new URL(request.url ?? "/", "http://agent.invalid");
          const error = url.searchParams.get("error");
          const code = url.searchParams.get("code");
          record({
            from: "agent",
            method: request.method ?? "GET",
            path: url.pathname,
            status: 200,
            request: error === null ? { code: "<redacted>" } : { error },
          });
          const came: OAuthAgentReturn =
            error !== null ? { kind: "refused", error } : { kind: "code", code: code ?? "" };
          Effect.runSync(Deferred.succeed(returned, came));
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          response.end(returnedPage);
        });
        opened.once("error", (error) =>
          resume(Effect.fail(failed("start the agent's sign-in return page", error.message))),
        );
        opened.listen(0, "127.0.0.1", () => resume(Effect.succeed(opened)));
      }),
      (opened) =>
        Effect.callback<void>((resume) => {
          opened.closeAllConnections();
          opened.close(() => resume(Effect.void));
        }),
    );
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const redirectUrl = `http://127.0.0.1:${port}/callback`;

    let serverUrl = options.mcpUrl;
    let client: OAuthClientInformationMixed | undefined;
    let tokens: OAuthTokens | undefined;
    let verifier = "";
    let authorization: URL | undefined;
    const provider: OAuthClientProvider = {
      get redirectUrl() {
        return redirectUrl;
      },
      get clientMetadata() {
        return {
          client_name: "Journey agent",
          redirect_uris: [redirectUrl],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        };
      },
      clientInformation: () => client,
      saveClientInformation: (information) => {
        client = information;
      },
      tokens: () => tokens,
      saveTokens: (saved) => {
        tokens = saved;
      },
      redirectToAuthorization: (url) => {
        authorization = url;
      },
      saveCodeVerifier: (saved) => {
        verifier = saved;
      },
      codeVerifier: () => verifier,
    };
    const recordingFetch = async (input: string | URL | Request, init?: RequestInit) => {
      const response = await freshConnectionFetch(input, init);
      const url = new URL(input instanceof Request ? input.url : input);
      record({
        from: "agent",
        method: init?.method ?? (input instanceof Request ? input.method : "GET"),
        path: url.pathname,
        status: response.status,
      });
      return response;
    };

    const authorizationUrl = (resourceUrl?: string) =>
      Effect.gen(function* () {
        serverUrl = resourceUrl ?? options.mcpUrl;
        const started = yield* promise("register with Executor and ask to sign in", () =>
          auth(provider, { serverUrl, fetchFn: recordingFetch }),
        );
        if (started !== "REDIRECT" || authorization === undefined)
          return yield* failed(
            "register with Executor and ask to sign in",
            `Executor did not send the agent to sign in (${started})`,
          );
        return authorization.href;
      });

    const answer = Deferred.await(returned).pipe(
      Effect.timeoutOrElse({
        duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
        orElse: () =>
          Effect.fail(
            failed(
              "wait for Executor to send the person back",
              `the person was not sent back within ${scaledText(journeyDefaults.stepWithinSeconds)}`,
            ),
          ),
      }),
    );

    const exchanged = Effect.gen(function* () {
      const came = yield* answer;
      if (came.kind !== "code")
        return yield* failed("exchange the code for a token", `Executor refused: ${came.error}`);
      const finished = yield* promise("exchange the code for a token", () =>
        auth(provider, {
          serverUrl,
          authorizationCode: came.code,
          fetchFn: recordingFetch,
        }),
      );
      if (finished !== "AUTHORIZED")
        return yield* failed("exchange the code for a token", `the exchange ended ${finished}`);
    });

    const connect: Effect.Effect<
      McpDriver,
      JourneyStepFailed,
      Scope.Scope | FileSystem.FileSystem | Path.Path
    > = Effect.gen(function* () {
      yield* exchanged;
      return yield* openAgent({
        mcpUrl: serverUrl,
        authProvider: provider,
        directory: options.directory,
        normaliser: options.normaliser,
      });
    });

    const token: Effect.Effect<OAuthAgentToken, JourneyStepFailed> = Effect.gen(function* () {
      yield* exchanged;
      if (tokens === undefined || client === undefined)
        return yield* failed("exchange the code for a token", "Executor returned no token");
      return {
        credential: {
          label: "the client's OAuth access token",
          value: Redacted.make(tokens.access_token),
        },
        clientId: client.client_id,
      };
    });

    const unauthorized = promise("try the MCP server without signing in", () =>
      recordingFetch(serverUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }).then((response) => response.status),
    );

    return {
      authorizationUrl,
      returned: answer,
      connect,
      token,
      unauthorized,
      exchanges: Ref.get(exchanges),
    };
  });
