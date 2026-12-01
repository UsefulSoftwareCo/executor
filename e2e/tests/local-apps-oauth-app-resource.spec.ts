import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { createHash, randomBytes } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { callersApartApp } from "../support/callers-apart-app.ts";
import { agentAndPerson } from "../support/google-apps.ts";
import { McpClient } from "../support/mcp-client.ts";
import { pairLocalOperator } from "../support/mcp-consent.ts";
import { consentTo } from "../support/mcp-connections.ts";
import { Target } from "../support/platform.ts";
import { Api, body } from "../support/api.ts";
import { serverControl } from "../support/server-control.ts";
import { authorizeAnswer } from "../support/authorize-answer.ts";

const appResource = (origin: string, slug: string) => `${origin}/mcp/apps/${slug}`;
const Registered = Schema.Struct({ client_id: Schema.String });
const Opened = Schema.Struct({ url: Schema.String });
const Grants = Schema.Array(
  Schema.Struct({ clientId: Schema.String, grant: Schema.Struct({ id: Schema.String }) }),
);

layer(TestLive, { excludeTestServices: true })("Local OAuth for an app's MCP URL", (it) => {
  it.effect(scenarios.localAppsOAuthAppResourceOff.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const origin = (yield* Target).metadata.origin;
        const operator = yield* pairLocalOperator;
        const plain = yield* consentTo(operator, `${origin}/mcp`);
        expect(plain.refused, "authorize answers for Executor's own MCP URL").toBeNull();
        const named = yield* consentTo(
          operator,
          appResource(origin, `named-${crypto.randomUUID().slice(0, 8)}`),
        );
        expect(
          named.refused,
          "with new-format apps off, an app's MCP URL is no OAuth resource, as before the build",
        ).toBe("invalid_target");
        const signedOut = yield* authorizeAnswer(
          yield* (yield* Api).session(),
          appResource(origin, `named-${crypto.randomUUID().slice(0, 8)}`),
          "named",
        );
        expect(
          signedOut.error,
          "before sign-in too, with new-format apps off, an app's MCP URL is no OAuth resource, as before the build",
        ).toBe("invalid_target");
      }),
    ),
  );

  it.effect(scenarios.localAppsOAuthAppResourceOn.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const origin = (yield* Target).metadata.origin;
        const operator = yield* pairLocalOperator;
        const unknown = yield* consentTo(
          operator,
          appResource(origin, `nobody-${crypto.randomUUID().slice(0, 8)}`),
        );
        expect(
          unknown.refused,
          "a slug that is no new-format app is no OAuth resource, and nothing is made for it",
        ).toBe("invalid_target");
        const agent = yield* agentAndPerson("oauth-app-resource");
        const app = yield* agent.deploy("Deploy a new-format app", {
          name: `OAuth resource ${crypto.randomUUID().slice(0, 8)}`,
          files: callersApartApp("oauth-resource"),
        });
        yield* Effect.addFinalizer(() =>
          agent.send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie),
        );
        const served = yield* consentTo(operator, appResource(origin, app.slug));
        expect(
          served.refused,
          "a deployed new-format app's MCP URL is an OAuth resource and reaches consent",
        ).toBeNull();
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.localAppsOAuthConsentAfterOff.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          http = yield* HttpClient.HttpClient;
        const origin = (yield* Target).metadata.origin;
        const operator = yield* pairLocalOperator;
        const agent = yield* agentAndPerson("oauth-consent-after-off");
        const app = yield* agent.deploy("Deploy a new-format app", {
          name: `Consent after off ${crypto.randomUUID().slice(0, 8)}`,
          files: callersApartApp("consent-after-off"),
        });
        const switchTo = (value: "true" | "false") =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, { EXECUTOR_APPS_PLATFORM: value });
            yield* serverControl("start");
          });
        yield* Effect.addFinalizer(() =>
          Effect.andThen(switchTo("true"), agent.send("DELETE", `/v1/apps/${app.id}`)).pipe(
            Effect.orDie,
          ),
        );
        const resource = appResource(origin, app.slug);
        const redirect = "http://127.0.0.1:9/callback";
        const { client_id: clientId } = yield* body(
          Registered,
          yield* api.request(yield* api.session(), "POST", "/api/auth/oauth2/register", {
            client_name: "Consent after off client",
            redirect_uris: [redirect],
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
          }),
        );
        const verifier = randomBytes(32).toString("base64url");
        const openConsent = Effect.gen(function* () {
          const query = new URLSearchParams({
            response_type: "code",
            client_id: clientId,
            redirect_uri: redirect,
            code_challenge: createHash("sha256").update(verifier).digest("base64url"),
            code_challenge_method: "S256",
            scope: "mcp offline_access",
            resource,
            state: randomBytes(16).toString("hex"),
          });
          const opened = yield* api.request(
            operator,
            "GET",
            `/api/auth/oauth2/authorize?${query.toString()}`,
            undefined,
            { accept: "application/json" },
          );
          expect(opened.status, JSON.stringify(opened.body)).toBe(200);
          const page = new URL((yield* body(Opened, opened)).url, origin);
          expect(page.searchParams.get("error"), "the app's MCP URL reaches consent").toBeNull();
          return page.search.slice(1);
        });
        const consent = (query: string) =>
          api.request(operator, "POST", "/api/auth/oauth2/consent", {
            accept: true,
            oauth_query: query,
          });
        const grantsOfClient = Effect.map(
          Effect.flatMap(api.request(operator, "GET", "/api/auth/mcp/grants"), (listed) =>
            body(Grants, listed),
          ),
          (grants) =>
            grants.filter((grant) => grant.clientId === clientId).map((grant) => grant.grant.id),
        );

        const first = yield* consent(yield* openConsent);
        expect(first.status, JSON.stringify(first.body)).toBe(200);
        const code = new URL((yield* body(Opened, first)).url).searchParams.get("code") ?? "";
        const exchanged = yield* Effect.scoped(
          Effect.map(
            http.execute(
              HttpClientRequest.post(`${origin}/api/auth/oauth2/token`).pipe(
                HttpClientRequest.bodyUrlParams({
                  grant_type: "authorization_code",
                  client_id: clientId,
                  code,
                  code_verifier: verifier,
                  redirect_uri: redirect,
                  resource,
                }),
              ),
            ),
            (response) => response.status,
          ),
        );
        expect(exchanged, "with new-format apps on, the app's grant is issued").toBe(200);
        const before = yield* grantsOfClient;
        expect(before.length, "the client holds one grant for the app").toBe(1);

        const retained = yield* openConsent;
        yield* switchTo("false");
        const submitted = yield* consent(retained);
        expect(
          { status: submitted.status, body: submitted.body },
          "a consent page opened while new-format apps were on, submitted after they were switched off, is refused as no resource and mints no code",
        ).toMatchObject({ status: 400, body: { error: "invalid_target" } });
        expect(
          yield* grantsOfClient,
          "no grant was made for the app and the client's earlier grant was not replaced",
        ).toEqual(before);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
