import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { freshConnectionHttpClient, hostedAppTestHost, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./connection-shared-account.verifies.ts";

const source = (personal: "desk" | "desk.many()") => `
import { defineApp, defineProvider, header, object, query, router, secrets, string } from "apps";
const desk = defineProvider({
  name: "Desk",
  hosts: ["desk.invalid"],
  auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }), request: ({ token }) => [header("Authorization", token)] }) },
  health: async () => {},
});
const status = query({ input: object({}) }, async (ctx) => ({
  shared: ctx.app.accounts.workspace !== undefined,
  personal: [ctx.user?.accounts.service ?? []].flat().length,
}));
export default defineApp(
  { app: { accounts: { workspace: desk } }, user: { accounts: { service: ${personal} } } },
  async () => ({ tools: router({ status }) }),
);
`;

const redirect = "http://127.0.0.1:9876/callback";
const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);

const signIn = (
  agent: HttpClient.HttpClient,
  person: HttpClient.HttpClient,
  options: { readonly baseUrl: string; readonly organization: string; readonly resource: string },
) =>
  Effect.gen(function* () {
    const registered = yield* agent.execute(
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/api/auth/oauth2/register"), {
        client_name: "Shared account client",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    );
    const { client_id } = yield* decode(
      Schema.Struct({ client_id: Schema.String }),
      yield* registered.text,
    );
    const page = yield* person
      .execute(
        HttpClientRequest.get("/api/auth/oauth2/authorize", { accept: "text/html" }).pipe(
          HttpClientRequest.setUrlParams({
            client_id,
            redirect_uri: redirect,
            response_type: "code",
            scope: "mcp offline_access",
            code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
            code_challenge_method: "S256",
            state: "shared-account",
            resource: options.resource,
          }),
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          mode: "same-origin",
          redirect: "manual",
        }),
      );
    expect(page.headers["location"]).toContain("/mcp/authorize?");
    const consent = yield* person.execute(
      HttpClientRequest.post("/api/auth/oauth2/consent", { acceptJson: true }).pipe(
        HttpClientRequest.setHeader("x-executor-organization", options.organization),
        HttpClientRequest.bodyJsonUnsafe({
          accept: true,
          oauth_query: new URL(page.headers["location"] ?? "", options.baseUrl).search.slice(1),
        }),
      ),
    );
    const consented = yield* consent.text;
    expect(consent.status, consented).toBe(200);
    const { url } = yield* decode(Schema.Struct({ url: Schema.String }), consented);
    const token = yield* agent.execute(
      HttpClientRequest.bodyUrlParams(HttpClientRequest.post("/api/auth/oauth2/token"), {
        grant_type: "authorization_code",
        client_id,
        redirect_uri: redirect,
        code: new URL(url).searchParams.get("code") ?? "",
        code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        resource: options.resource,
      }),
    );
    const issued = yield* token.text;
    expect(token.status, token.status === 200 ? "" : issued).toBe(200);
    return (yield* decode(
      Schema.Struct({ access_token: Schema.RedactedFromValue(Schema.String) }),
      issued,
    )).access_token;
  });

const manifest = (name: string, version: string) => ({
  path: "package.json",
  content: JSON.stringify({
    name: name.toLowerCase(),
    type: "module",
    dependencies: { apps: version },
  }),
});

const setup = Effect.gen(function* () {
  const host = yield* hostedAppTestHost;
  const api = yield* host.api(HostedApi);
  const organization = OrganizationId.make(host.organization.id);
  const release = yield* api.framework.release({ params: { organization } });
  const deploy = (name: string, personal: "desk" | "desk.many()") =>
    Effect.gen(function* () {
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name,
          files: [{ path: "index.ts", content: source(personal) }, manifest(name, release.version)],
        },
      });
      const params = { organization, app: app.id };
      const { revision } = yield* api.appManagement.source({ params });
      yield* api.appManagement.deploy({ params, payload: { commit: revision.commit } });
      const { revision: access } = yield* api.resourceAccess.app({ params });
      yield* api.resourceAccess.shareApp({
        params,
        payload: { audience: { kind: "everyone" }, revision: access },
      });
      return app.id;
    });
  const joined = yield* host.member;
  const member = yield* joined.http();
  const memberApi = yield* joined.api(HostedApi);
  const save = (id: string, app: string) =>
    member
      .execute(
        HttpClientRequest.bodyJsonUnsafe(
          HttpClientRequest.post(`/api/organizations/${organization}/mcp-connections`),
          {
            id: `${id}-${app}`,
            name: id,
            apps: [{ app, runsAs: [{ kind: "app" }], tools: { kind: "all" } }],
          },
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => ({ status: response.status, text })),
        ),
      );
  const app = yield* deploy("Optional", "desk.many()");
  const target = { organization, app };
  const shared = yield* api.appAccounts.appConnect({
    params: { ...target, requirement: "workspace" },
    payload: {},
  });
  yield* api.accounts.submit({
    params: { organization, connection: shared.id },
    payload: { method: "token", fields: Redacted.make({ token: "shared-token" }) },
  });
  const personal = yield* memberApi.appAccounts.userConnect({
    params: { ...target, requirement: "service" },
    payload: {},
  });
  yield* memberApi.accounts.submit({
    params: { organization, connection: personal.id },
    payload: { method: "token", fields: Redacted.make({ token: "personal-token" }) },
  });
  expect(yield* memberApi.appAccounts.userList({ params: target })).toHaveLength(1);
  const optional = yield* save("optional", app);
  expect(optional.status, optional.text).toBe(200);

  const { url } = yield* decode(Schema.Struct({ url: Schema.String }), optional.text);
  const token = yield* signIn(yield* host.http({ credential: "none" }), member, {
    baseUrl: host.baseUrl,
    organization,
    resource: url,
  });
  const agent = yield* HttpClient.HttpClient.pipe(Effect.provide(freshConnectionHttpClient));
  const post = (body: object, session?: string) =>
    agent.execute(
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.setHeaders({
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
          ...(session === undefined ? {} : { "mcp-session-id": session }),
        }),
        HttpClientRequest.bodyJsonUnsafe({ jsonrpc: "2.0", ...body }),
      ),
    );
  const opened = yield* post({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "shared-account", version: "0" },
    },
  });
  expect(opened.status, yield* opened.text).toBe(200);
  const session = opened.headers["mcp-session-id"];
  yield* post({ method: "notifications/initialized" }, session);
  const call = Effect.gen(function* () {
    const called = yield* post(
      {
        id: 2,
        method: "tools/call",
        params: {
          name: "execute",
          arguments: { code: "return JSON.stringify(await tools.optional.status({}))" },
        },
      },
      session,
    );
    const answer = yield* called.text;
    expect(called.status, answer).toBe(200);
    return answer.replaceAll("\\", "");
  });
  return { api, target, release, deploy, save, call };
});

const onSharedAccount = '{"shared":true,"personal":0}';

tests(declarations, {
  "personal-accounts-are-optional": () =>
    Effect.gen(function* () {
      const { call, deploy, save } = yield* setup;
      const needs = yield* save("needs", yield* deploy("Needs", "desk"));
      expect(needs.status, needs.text).toBe(400);
      expect(needs.text).toContain('"reason":"target"');
      expect(yield* call).toContain(onSharedAccount);
    }),
  "every-call-checks-access": () =>
    Effect.gen(function* () {
      const { api, call, release, target } = yield* setup;
      const refused = (because: string) =>
        Effect.map(call, (answer) => {
          expect(answer, because).not.toContain('"shared":');
          return answer;
        });
      const publish = (personal: "desk" | "desk.many()") =>
        Effect.gen(function* () {
          const current = yield* api.appManagement.source({ params: target });
          const next = yield* api.appManagement.commit({
            params: target,
            payload: {
              expected: current.revision.commit,
              message: `Personal accounts: ${personal}`,
              files: [
                { path: "index.ts", content: source(personal) },
                manifest("Optional", release.version),
              ],
            },
          });
          yield* api.appManagement.deploy({
            params: target,
            payload: { commit: next.revision.commit },
          });
        });
      expect(yield* call).toContain(onSharedAccount);

      yield* publish("desk");
      expect(yield* refused("the app now needs a personal account")).toContain(
        "but not running it with the account",
      );
      yield* publish("desk.many()");
      expect(yield* call).toContain(onSharedAccount);

      const [linked] = yield* api.appAccounts.appList({ params: target });
      if (linked === undefined) return yield* Effect.die("The shared account is not linked");
      const link = { ...target, requirement: "workspace", account: linked.account.id };
      yield* api.appAccounts.appUnlink({ params: link });
      yield* refused("the shared account is no longer linked");
      yield* api.appAccounts.appLink({ params: link });
      expect(yield* call).toContain(onSharedAccount);

      const { revision } = yield* api.resourceAccess.app({ params: target });
      yield* api.resourceAccess.shareApp({
        params: target,
        payload: { audience: { kind: "private" }, revision },
      });
      yield* refused("the member can no longer use the app");
    }),
});
