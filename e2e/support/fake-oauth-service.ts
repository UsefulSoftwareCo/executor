import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";

export const fakeOAuthService = Effect.gen(function* () {
  const state = {
    refreshes: 0,
    issued: 0,
    profileStatus: 200,
    lifetime: undefined as number | undefined,
    renewal: "rotates" as "rotates" | "keeps" | "refused",
    granted: undefined as string | undefined,
  };
  const forgotten = new Set<string>();
  const presented: Array<string> = [];
  const dataCalls: Array<{ readonly token: string; readonly status: number }> = [];
  const modelCalls: Array<{ readonly authorization: string; readonly body: string }> = [];
  const modelProfileChecks: Array<string> = [];
  const heard: Array<{ readonly hook: string; readonly name: string; readonly cause: string }> = [];
  let origin = "";
  const json = (value: unknown, status = 200) => HttpServerResponse.jsonUnsafe(value, { status });
  const routes = Layer.mergeAll(
    HttpRouter.add(
      "GET",
      "/.well-known/oauth-authorization-server",
      Effect.sync(() =>
        json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      "/register",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const metadata = (yield* request.json) as object;
        return json(
          { ...metadata, client_id: "fake-client", token_endpoint_auth_method: "none" },
          201,
        );
      }).pipe(Effect.orDie),
    ),
    HttpRouter.add(
      "POST",
      "/token",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const form = new URLSearchParams(yield* request.text);
        const grant = form.get("grant_type");
        if (grant === "refresh_token") {
          state.refreshes += 1;
          presented.push(form.get("refresh_token") ?? "");
          if (state.renewal === "refused") return json({ error: "invalid_grant" }, 400);
        }
        state.issued += 1;
        const keeps = grant === "refresh_token" && state.renewal === "keeps";
        return json({
          access_token: `fake-access-${state.issued}`,
          ...(keeps ? {} : { refresh_token: `fake-refresh-${state.issued}` }),
          token_type: "Bearer",
          ...(state.granted === undefined ? {} : { scope: state.granted }),
          ...(state.lifetime !== undefined
            ? { expires_in: state.lifetime }
            : grant === "authorization_code"
              ? { expires_in: 5 }
              : {}),
        });
      }).pipe(Effect.orDie),
    ),
  );
  const profile = HttpRouter.add(
    "GET",
    "/me",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (state.profileStatus !== 200) return json({ error: "refused" }, state.profileStatus);
      return (request.headers.authorization ?? "").startsWith("Bearer fake-access-")
        ? json({ id: "user-42", login: "fake-person" })
        : json({ error: "unauthorized" }, 401);
    }),
  );
  const model = HttpRouter.add(
    "POST",
    "/v1/responses",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const text = yield* request.text;
      modelCalls.push({ authorization: request.headers.authorization ?? "", body: text });
      const asked = /"([^"]*one line:[^"]*)"/u.exec(text)?.[1] ?? "";
      return json({
        id: `resp_${modelCalls.length}`,
        object: "response",
        model: "gpt-5-mini",
        created_at: Math.floor(Date.now() / 1000),
        output: [
          {
            id: `msg_${modelCalls.length}`,
            type: "message",
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: `summary of: ${asked}`, annotations: [] }],
          },
        ],
      });
    }).pipe(Effect.orDie),
  );
  const models = HttpRouter.add(
    "GET",
    "/v1/models",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      modelProfileChecks.push(request.headers.authorization ?? "");
      return request.headers.authorization === "Bearer model-api-key"
        ? json({ object: "list", data: [] })
        : json({ error: "unauthorized" }, 401);
    }),
  );
  const data = HttpRouter.add(
    "GET",
    "/data",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const token = (request.headers.authorization ?? "").replace(/^Bearer /u, "");
      const status = token.startsWith("fake-access-") && !forgotten.has(token) ? 200 : 401;
      dataCalls.push({ token, status });
      return status === 200 ? json({ ok: true }) : json({ error: "unauthorized" }, 401);
    }),
  );
  const unlinks = HttpRouter.add(
    "GET",
    "/heard",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const query = new URL(request.url, "http://fake.internal").searchParams;
      heard.push({
        hook: query.get("hook") ?? "",
        name: query.get("name") ?? "",
        cause: query.get("cause") ?? "",
      });
      return json({ ok: true });
    }),
  );
  const services = yield* Layer.build(
    HttpRouter.serve(Layer.mergeAll(routes, profile, model, models, data, unlinks), {
      disableLogger: true,
      disableListenLog: true,
    }).pipe(Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 }))),
  );
  const server = yield* HttpServer.HttpServer.pipe(Effect.provideContext(services));
  if (!("port" in server.address))
    return yield* Effect.die("The OAuth fixture needs a TCP listener");
  origin = `http://127.0.0.1:${server.address.port}`;
  return {
    origin,
    approve: (authorizationUrl: string) =>
      Effect.sync(() => {
        const asked = new URL(authorizationUrl);
        const back = new URL(asked.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("code", "fake-code");
        back.searchParams.set("state", asked.searchParams.get("state") ?? "");
        back.searchParams.set("iss", origin);
        return back.href;
      }),
    refreshes: Effect.sync(() => state.refreshes),
    modelCalls: Effect.sync(() => [...modelCalls]),
    modelProfileChecks: Effect.sync(() => [...modelProfileChecks]),
    heard: Effect.sync(() => [...heard]),
    latestAccess: Effect.sync(() => `fake-access-${state.issued}`),
    forget: (token: string) =>
      Effect.sync(() => {
        forgotten.add(token);
      }),
    renewals: (mode: "rotates" | "keeps" | "refused", lifetime?: number) =>
      Effect.sync(() => {
        state.renewal = mode;
        state.lifetime = lifetime;
      }),
    grants: (scope: string) =>
      Effect.sync(() => {
        state.granted = scope;
      }),
    presentedRefreshTokens: Effect.sync(() => [...presented]),
    dataCalls: Effect.sync(() => [...dataCalls]),
    profileAnswers: (status: number) =>
      Effect.sync(() => {
        state.profileStatus = status;
      }),
  };
});
