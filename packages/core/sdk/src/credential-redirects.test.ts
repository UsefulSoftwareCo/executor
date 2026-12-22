import { describe, expect, it } from "@effect/vitest";
import { Effect, Exit, Ref } from "effect";
import { HttpClient, HttpClientRequest, HttpServerResponse } from "effect/unstable/http";

import { createExecutor } from "./executor";
import { makeHostedFetch } from "./hosted-http-client";
import { discoverProtectedResourceMetadata, registerDynamicClient } from "./oauth-discovery";
import { exchangeAuthorizationCode, refreshAccessToken } from "./oauth-helpers";
import { definePlugin } from "./plugin";
import { makeTestConfig, serveTestHttpApp } from "./testing";

const KEY = "dummy-api-key";
const SECRET = "dummy-client-secret";

interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** An origin that records its requests and answers with JSON. */
const recording = (answer: unknown = { ok: true }) =>
  Effect.gen(function* () {
    const received = yield* Ref.make<ReadonlyArray<Received>>([]);
    const server = yield* serveTestHttpApp((request) =>
      Effect.gen(function* () {
        const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
        yield* Ref.update(received, (all) => [
          ...all,
          { method: request.method, url: request.url, headers: request.headers, body },
        ]);
        return HttpServerResponse.jsonUnsafe(answer);
      }),
    );
    return { url: server.url, received: Ref.get(received) };
  });

/** An origin that answers every path under `/from` with a redirect. */
const redirecting = (status: number, location: (url: URL) => string) =>
  Effect.gen(function* () {
    const received = yield* Ref.make<ReadonlyArray<Received>>([]);
    const server = yield* serveTestHttpApp((request) =>
      Effect.gen(function* () {
        const url = new URL(request.url, "http://configured");
        const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
        yield* Ref.update(received, (all) => [
          ...all,
          { method: request.method, url: request.url, headers: request.headers, body },
        ]);
        return url.pathname === "/from"
          ? HttpServerResponse.empty({ status, headers: { location: location(url) } })
          : HttpServerResponse.jsonUnsafe({ ok: true });
      }),
    );
    return { url: server.url, received: Ref.get(received) };
  });

const carrying = (received: ReadonlyArray<Received>, ...secrets: ReadonlyArray<string>) =>
  received.filter((request) => secrets.some((secret) => JSON.stringify(request).includes(secret)));

describe("hosted fetch without the policy applied by its caller", () => {
  it.effect("keeps custom headers and bodies with their origin", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const other = yield* recording();
        const hosted = makeHostedFetch({ allowLocalNetwork: true });
        const read = yield* redirecting(302, () => other.url("/moved"));
        yield* Effect.promise(() => hosted(read.url("/from"), { headers: { "x-api-key": KEY } }));
        const write = yield* redirecting(307, () => other.url("/moved"));
        const exit = yield* Effect.tryPromise(() =>
          hosted(write.url("/from"), { method: "POST", body: SECRET }),
        ).pipe(Effect.exit);

        expect(Exit.isFailure(exit)).toBe(true);
        expect(yield* other.received).toHaveLength(1);
        expect(carrying(yield* other.received, KEY, SECRET)).toEqual([]);
      }),
    ),
  );
});

describe("OAuth requests", () => {
  const token = { access_token: "new", token_type: "Bearer" };

  for (const [name, fetch] of [
    ["the global fetch", undefined],
    ["the hosted fetch", makeHostedFetch({ allowLocalNetwork: true })],
  ] as const) {
    for (const requestFormat of ["form", "json"] as const) {
      const input = (tokenUrl: string) => ({
        tokenUrl,
        clientId: "client",
        clientSecret: SECRET,
        requestFormat,
        endpointUrlPolicy: { allowHttp: true },
        ...(fetch === undefined ? {} : { fetch }),
      });

      it.effect(`keeps a ${requestFormat} token request with its origin with ${name}`, () =>
        Effect.scoped(
          Effect.gen(function* () {
            const other = yield* recording(token);
            const server = yield* redirecting(307, () => other.url("/token"));
            const refresh = yield* refreshAccessToken({
              ...input(server.url("/from")),
              refreshToken: "dummy-refresh-token",
            }).pipe(Effect.flip);
            yield* exchangeAuthorizationCode({
              ...input(server.url("/from")),
              redirectUrl: "http://localhost/callback",
              codeVerifier: "dummy-verifier",
              code: "dummy-code",
            }).pipe(Effect.flip);

            expect(yield* other.received).toEqual([]);
            expect(refresh.message).toContain(other.url("/token"));
          }),
        ),
      );
    }
  }

  it.effect("keeps a client registration with its origin", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const other = yield* recording({ client_id: "other" });
        const server = yield* redirecting(307, () => other.url("/register"));
        const error = yield* registerDynamicClient(
          {
            registrationEndpoint: server.url("/from"),
            metadata: { redirect_uris: ["http://localhost/callback"] },
            initialAccessToken: SECRET,
          },
          { endpointUrlPolicy: { allowHttp: true } },
        ).pipe(Effect.flip);

        expect(yield* other.received).toEqual([]);
        expect(JSON.stringify(error)).toContain(other.url("/register"));
      }),
    ),
  );

  it.effect("keeps the resource's credentials with its origin during discovery", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const other = yield* recording({});
        const resource = yield* serveTestHttpApp((request) =>
          Effect.succeed(
            HttpServerResponse.empty({
              status: 302,
              headers: { location: other.url(new URL(request.url, "http://x").pathname) },
            }),
          ),
        );
        yield* discoverProtectedResourceMetadata(resource.url("/mcp"), {
          resourceHeaders: { "x-api-key": KEY },
          endpointUrlPolicy: { allowHttp: true },
        }).pipe(Effect.exit);

        const received = yield* other.received;
        expect(received.length).toBeGreaterThan(0);
        expect(carrying(received, KEY)).toEqual([]);
      }),
    ),
  );
});

describe("a plugin's own requests", () => {
  const redirectedPlugin = definePlugin(() => ({
    id: "redirected" as const,
    storage: () => ({}),
    extension: (ctx) => ({
      read: (url: string) =>
        Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient;
          const response = yield* client.execute(
            HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("x-api-key", KEY)),
          );
          return response.status;
        }).pipe(Effect.provide(ctx.httpClientLayer), Effect.orDie),
    }),
  }));

  it.effect("keep their credential with its origin by default", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const other = yield* recording();
        const api = yield* redirecting(302, () => other.url("/moved"));
        const executor = yield* createExecutor(
          makeTestConfig({ plugins: [redirectedPlugin()] as const }),
        );

        expect(yield* executor.redirected.read(api.url("/from"))).toBe(200);
        expect(yield* other.received).toHaveLength(1);
        expect(carrying(yield* other.received, KEY)).toEqual([]);
      }),
    ),
  );
});
