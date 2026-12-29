import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { LocalAuthApi } from "@executor-js/local-server/auth";
import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClientRequest as Request } from "effect/http";
import declarations from "./connection-shared-account.verifies.ts";

const source = (personal: string) => `
import { defineApp, defineProvider, header, object, query, router, secrets, string } from "apps";
const desk = defineProvider({
  name: "Desk",
  hosts: ["desk.invalid"],
  auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }), request: ({ token }) => [header("Authorization", token)] }) },
  health: async () => {},
});
const accounts = query({ input: object({}) }, async (ctx) => ({
  shared: ctx.app.accounts.workspace !== undefined,
  personal: [ctx.user?.accounts.service ?? []].flat().length,
}));
export default defineApp(
  { app: { accounts: { workspace: desk } }, user: { accounts: { service: ${personal} } } },
  async () => ({ tools: router({ accounts }) }),
);
`;

const severalSource = (provider: string) => `
import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";
const desk = defineProvider({
  name: "${provider}",
  auth: { token: secrets({ label: "Token", fields: object({ token: string({ title: "Token" }) }) }) },
});
const accounts = query({ input: object({}) }, async (ctx) => (ctx.user?.accounts.service ?? []).map(({ id }) => id));
export default defineApp({ user: { accounts: { service: desk.many() } } }, { tools: router({ accounts }) });
`;

const redirect = "http://127.0.0.1:9876/callback";
const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);

const signIn = (host: Effect.Success<typeof localHost>, resource: string) =>
  Effect.gen(function* () {
    const agent = yield* host.http({ credential: "none" });
    const browser = yield* host.http({ credential: "none", origin: host.baseUrl });
    const registered = yield* agent.execute(
      Request.bodyJsonUnsafe(Request.post("/api/auth/oauth2/register"), {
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
    const page = yield* agent
      .execute(
        Request.get("/api/auth/oauth2/authorize", { accept: "text/html" }).pipe(
          Request.setUrlParams({
            client_id,
            redirect_uri: redirect,
            response_type: "code",
            scope: "mcp offline_access",
            code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
            code_challenge_method: "S256",
            state: "shared-account",
            resource,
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
    const operator = yield* host.api(LocalAuthApi);
    const link = yield* operator.auth.pair();
    const paired = yield* browser.execute(
      Request.bodyJsonUnsafe(Request.post("/auth/exchange"), {
        token: new URL(Redacted.value(link.url)).hash.replace("#pair=", ""),
      }),
    );
    expect(paired.status).toBe(200);
    const consent = yield* browser.execute(
      Request.bodyJsonUnsafe(Request.post("/api/auth/oauth2/consent", { acceptJson: true }), {
        accept: true,
        oauth_query: new URL(page.headers["location"] ?? "", host.baseUrl).search.slice(1),
      }),
    );
    const consented = yield* consent.text;
    expect(consent.status, consented).toBe(200);
    const { url } = yield* decode(Schema.Struct({ url: Schema.String }), consented);
    const token = yield* agent.execute(
      Request.bodyUrlParams(Request.post("/api/auth/oauth2/token"), {
        grant_type: "authorization_code",
        client_id,
        redirect_uri: redirect,
        code: new URL(url).searchParams.get("code") ?? "",
        code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
        resource,
      }),
    );
    expect(token.status).toBe(200);
    return (yield* decode(
      Schema.Struct({ access_token: Schema.RedactedFromValue(Schema.String) }),
      yield* token.text,
    )).access_token;
  });

const executeAs = (host: Effect.Success<typeof localHost>, url: string, code: string) =>
  Effect.gen(function* () {
    const token = yield* signIn(host, url);
    const { pathname, search } = new URL(url);
    const post = (body: object, session?: string) =>
      agent.execute(
        Request.post(`${pathname}${search}`).pipe(
          Request.bearerToken(token),
          Request.setHeaders({
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
            ...(session === undefined ? {} : { "mcp-session-id": session }),
          }),
          Request.bodyJsonUnsafe({ jsonrpc: "2.0", ...body }),
        ),
      );
    const agent = yield* host.http({ credential: "none" });
    const opened = yield* post({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "shared-account", version: "0" },
      },
    });
    expect(opened.status).toBe(200);
    const session = opened.headers["mcp-session-id"];
    yield* post({ method: "notifications/initialized" }, session);
    const called = yield* post(
      {
        id: 2,
        method: "tools/call",
        params: {
          name: "execute",
          arguments: { code },
        },
      },
      session,
    );
    const answer = yield* called.text;
    expect(called.status, answer).toBe(200);
    return answer;
  });

tests(declarations, {
  "personal-accounts-are-optional": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const send = (request: Request.HttpClientRequest) =>
        client.execute(request).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text) => ({ status: response.status, text })),
          ),
          Effect.scoped,
        );
      const { version } = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
      )((yield* send(Request.get("/api/framework/release"))).text);
      const connect = (app: string, requirement: string) =>
        Effect.gen(function* () {
          const connected = yield* send(
            Request.bodyJsonUnsafe(
              Request.post(`/dashboard/api/apps/${app}/accounts/${requirement}/connections`),
              { method: "token", fields: { token: "desk-token" }, label: requirement },
            ),
          );
          expect(connected.status, connected.text).toBe(200);
        });
      const deploy = (name: string, personal: string) =>
        Effect.gen(function* () {
          const deployed = yield* send(
            Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
              owner: "local",
              name,
              files: [
                { path: "index.ts", content: source(personal) },
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: name.toLowerCase(),
                    type: "module",
                    dependencies: { apps: version },
                  }),
                },
              ],
            }),
          );
          expect(deployed.status, deployed.text).toBe(200);
          const { app } = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(Schema.Struct({ app: Schema.Struct({ id: Schema.String }) })),
          )(deployed.text);
          return app.id;
        });
      const runsAsApp = (app: string) => [
        { app, runsAs: [{ kind: "app" }], tools: { kind: "all" } },
      ];
      const save = (id: string, app: string) =>
        send(
          Request.bodyJsonUnsafe(Request.post("/dashboard/api/mcp/connections"), {
            id,
            name: id,
            apps: runsAsApp(app),
          }),
        );
      const edit = (id: string, app: string) =>
        send(
          Request.bodyJsonUnsafe(Request.put(`/dashboard/api/mcp/connections/${id}`), {
            name: id,
            apps: runsAsApp(app),
          }),
        );
      const needsApp = yield* deploy("Needs", "desk");
      const needs = yield* save("needs", needsApp);
      expect(needs.status, needs.text).toBe(400);
      const app = yield* deploy("Optional", "desk.many()");
      yield* connect(app, "app/workspace");
      yield* connect(app, "user/service");
      const optional = yield* save("optional", app);
      expect(optional.status, optional.text).toBe(200);
      const refused = yield* edit("optional", needsApp);
      expect(refused.status, refused.text).toBe(400);
      const kept = yield* edit("optional", app);
      expect(kept.status, kept.text).toBe(200);

      const { url } = yield* decode(Schema.Struct({ url: Schema.String }), optional.text);
      const answer = yield* executeAs(
        host,
        url,
        "return JSON.stringify(await tools.optional.accounts({}))",
      );
      expect(answer.replaceAll("\\", "")).toContain('{"shared":true,"personal":0}');
    }),
  "chosen-account-is-kept": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const sent = (request: Request.HttpClientRequest) =>
        Effect.gen(function* () {
          const response = yield* client.execute(request);
          const text = yield* response.text;
          expect(response.status, text).toBe(200);
          return text;
        }).pipe(Effect.scoped);
      const { version } = yield* decode(
        Schema.Struct({ version: Schema.String }),
        yield* sent(Request.get("/api/framework/release")),
      );
      const deploy = (provider: string, app?: string) =>
        sent(
          Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
            owner: "local",
            ...(app === undefined ? { name: "Several" } : { app }),
            files: [
              { path: "index.ts", content: severalSource(provider) },
              {
                path: "package.json",
                content: JSON.stringify({
                  name: "several",
                  type: "module",
                  dependencies: { apps: version },
                }),
              },
            ],
          }),
        ).pipe(
          Effect.flatMap((text) =>
            decode(Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }), text),
          ),
          Effect.map((deployed) => deployed.app.id),
        );
      const connect = (app: string) =>
        sent(
          Request.bodyJsonUnsafe(
            Request.post(`/dashboard/api/apps/${app}/accounts/user/service/connections`),
            { method: "token", fields: { token: "desk-token" } },
          ),
        ).pipe(
          Effect.flatMap((text) => decode(Schema.Struct({ id: Schema.String }), text)),
          Effect.map((account) => account.id),
        );
      const runAs = (app: string, id: string, account: string) =>
        Effect.gen(function* () {
          const saved = yield* sent(
            Request.bodyJsonUnsafe(Request.post("/dashboard/api/mcp/connections"), {
              id,
              name: id,
              apps: [{ app, runsAs: [{ kind: "account", id: account }], tools: { kind: "all" } }],
            }),
          );
          const { url } = yield* decode(Schema.Struct({ url: Schema.String }), saved);
          return (yield* executeAs(
            host,
            url,
            "return JSON.stringify(await tools.several.accounts({}))",
          )).replaceAll("\\", "");
        });
      const app = yield* deploy("Desk");
      const outdated = yield* connect(app);
      yield* deploy("Desk v2", app);
      const current = yield* connect(app);
      expect(yield* runAs(app, "current", current)).toContain(JSON.stringify([current]));
      const refused = yield* runAs(app, "outdated", outdated);
      expect(refused).toContain("different provider definition");
      expect(refused).not.toContain(current);
    }),
});
