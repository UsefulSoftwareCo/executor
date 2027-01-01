import { expect } from "@effect/vitest";
import { localInstallation, tests } from "@executor-js/lab";
import { LocalAuthApi } from "@executor-js/local-server/auth";
import { Effect, Fiber, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClientRequest as Request, type HttpClient } from "effect/http";
import declarations from "./mcp-connection-approval.verifies.ts";

const source = `
import { defineApp, mutation, object, query, router, string } from "apps";
import { always } from "apps/operations/approval";
const list = query({ input: object({}) }, async (ctx) =>
  ctx.sql.exec("SELECT message FROM notes").toArray().map(({ message }) => message));
const record = mutation({ input: object({ message: string() }), approval: always() }, async (ctx, { message }) => {
  ctx.sql.exec("INSERT INTO notes (message) VALUES (?)", message);
  return { saved: message };
});
export default defineApp({}, { tools: router({ list, record }) });
`;

const redirect = "http://127.0.0.1:9876/callback";
const connections = "/dashboard/api/mcp/connections";
const others = ["model", "native", "automatic"] as const;
type ApprovalMode = (typeof others)[number] | "browser";

const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
const Saved = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  name: Schema.String,
  policy: Schema.Struct({
    apps: Schema.Array(Schema.Unknown),
    approval: Schema.optionalKey(Schema.String),
  }),
});
const Paused = Schema.Struct({
  requestId: Schema.String,
  approvalUrl: Schema.String,
});

type Installation = Effect.Success<typeof localInstallation>;
type Host = Effect.Success<ReturnType<Installation>>;

const send = (client: HttpClient.HttpClient, request: Request.HttpClientRequest) =>
  client.execute(request).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.text, (text) => ({
        status: response.status,
        text,
        headers: response.headers,
      })),
    ),
    Effect.scoped,
  );
const ok = (client: HttpClient.HttpClient, request: Request.HttpClientRequest) =>
  send(client, request).pipe(
    Effect.map(({ status, text }) => {
      expect(status, text).toBe(200);
      return text;
    }),
  );

const access = (app: string) => ({
  apps: [{ app, runsAs: [{ kind: "app" }], tools: { kind: "all" } }] as const,
});

const prepare = Effect.gen(function* () {
  const installation = yield* localInstallation;
  const app = yield* Effect.scoped(
    Effect.gen(function* () {
      const admin = yield* (yield* installation()).http();
      const { version } = yield* decode(
        Schema.Struct({ version: Schema.String }),
        yield* ok(admin, Request.get("/api/framework/release")),
      );
      const deployed = yield* ok(
        admin,
        Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
          owner: "local",
          name: "Notes",
          files: [
            { path: "index.ts", content: source },
            {
              path: "migrations/0001_notes.sql",
              content: "CREATE TABLE notes (message TEXT NOT NULL);\n",
            },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "notes",
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
      );
      const { app } = yield* decode(
        Schema.Struct({ app: Schema.Struct({ id: Schema.String }) }),
        deployed,
      );
      yield* ok(
        admin,
        Request.bodyJsonUnsafe(Request.post(connections), {
          id: "open",
          name: "Open",
          ...access(app.id),
        }),
      );
      return app.id;
    }),
  );
  yield* installation.saveBrowserConnection({
    id: "asks",
    name: "Asks",
    policy: access(app),
  });
  const host = yield* installation();
  return { app, host, admin: yield* host.http() };
});

const signIns = (host: Host) =>
  Effect.gen(function* () {
    const agent = yield* host.http({ credential: "none" });
    const browser = yield* host.http({ credential: "none", origin: host.baseUrl });
    const link = yield* (yield* host.api(LocalAuthApi)).auth.pair();
    yield* ok(
      browser,
      Request.bodyJsonUnsafe(Request.post("/auth/exchange"), {
        token: new URL(Redacted.value(link.url)).hash.replace("#pair=", ""),
      }),
    );
    const { client_id } = yield* decode(
      Schema.Struct({ client_id: Schema.String }),
      (yield* send(
        agent,
        Request.bodyJsonUnsafe(Request.post("/api/auth/oauth2/register"), {
          client_name: "Approval client",
          redirect_uris: [redirect],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      )).text,
    );
    const consent = (resource: string, chosen?: ApprovalMode) =>
      Effect.gen(function* () {
        const page = yield* send(
          agent,
          Request.get("/api/auth/oauth2/authorize", { accept: "text/html" }).pipe(
            Request.setUrlParams({
              client_id,
              redirect_uri: redirect,
              response_type: "code",
              scope: "mcp offline_access",
              code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
              code_challenge_method: "S256",
              state: "approval",
              resource,
            }),
          ),
        ).pipe(
          Effect.provideService(FetchHttpClient.RequestInit, {
            mode: "same-origin",
            redirect: "manual",
          }),
        );
        expect(page.headers["location"]).toContain("/mcp/authorize?");
        return yield* send(
          browser,
          Request.post("/api/auth/oauth2/consent", { acceptJson: true }).pipe(
            Request.setHeaders(
              chosen === undefined
                ? {}
                : { "x-executor-grant-settings": JSON.stringify({ mode: chosen }) },
            ),
            Request.bodyJsonUnsafe({
              accept: true,
              oauth_query: new URL(page.headers["location"] ?? "", host.baseUrl).search.slice(1),
            }),
          ),
        );
      });
    const refused = (resource: string, chosen?: ApprovalMode) =>
      Effect.map(consent(resource, chosen), ({ status, text }) => {
        expect(status, `${resource} ${chosen}: ${text}`).toBe(403);
        expect(text).toContain("only allows approvals in your browser");
      });
    const signedIn = (resource: string, chosen?: ApprovalMode) =>
      Effect.gen(function* () {
        const { status, text } = yield* consent(resource, chosen);
        expect(status, `${resource} ${chosen}: ${text}`).toBe(200);
        const { url } = yield* decode(Schema.Struct({ url: Schema.String }), text);
        const issued = yield* ok(
          agent,
          Request.bodyUrlParams(Request.post("/api/auth/oauth2/token"), {
            grant_type: "authorization_code",
            client_id,
            redirect_uri: redirect,
            code: new URL(url).searchParams.get("code") ?? "",
            code_verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
            resource,
          }),
        );
        return (yield* decode(
          Schema.Struct({ access_token: Schema.RedactedFromValue(Schema.String) }),
          issued,
        )).access_token;
      });
    return { agent, refused, signedIn };
  });

const session = (agent: HttpClient.HttpClient, token: Redacted.Redacted<string>, address: string) =>
  Effect.gen(function* () {
    const post = (body: object, id?: string) =>
      send(
        agent,
        Request.post(address).pipe(
          Request.bearerToken(token),
          Request.setHeaders({
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
            ...(id === undefined ? {} : { "mcp-session-id": id }),
          }),
          Request.bodyJsonUnsafe({ jsonrpc: "2.0", ...body }),
        ),
      );
    const opened = yield* post({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "approval", version: "0" },
      },
    });
    expect(opened.status, opened.text).toBe(200);
    const id = opened.headers["mcp-session-id"];
    yield* post({ method: "notifications/initialized" }, id);
    return (name: string, input: object) =>
      post({ id: 2, method: "tools/call", params: { name, arguments: input } }, id).pipe(
        Effect.map(({ status, text }) => {
          expect(status, text).toBe(200);
          return text.replaceAll("\\", "");
        }),
      );
  });

const paused = (answer: string) => {
  const requestId = /"requestId":\s*"([^"]+)"/u.exec(answer)?.[1];
  const approvalUrl = /"approvalUrl":\s*"([^"]+)"/u.exec(answer)?.[1];
  return Schema.decodeUnknownEffect(Paused)({ requestId, approvalUrl }).pipe(
    Effect.mapError(() => new Error(`The call did not wait for the browser: ${answer}`)),
    Effect.orDie,
  );
};
const written = (admin: HttpClient.HttpClient, app: string) =>
  ok(
    admin,
    Request.bodyJsonUnsafe(Request.post("/v1/tools/call"), { app, tool: "list", input: {} }),
  );

tests(declarations, {
  "asks-in-browser": () =>
    Effect.gen(function* () {
      const { admin, app, host } = yield* prepare;
      const { agent, refused, signedIn } = yield* signIns(host);
      const asks = `${host.baseUrl}/mcp?connection=asks`;
      const open = `${host.baseUrl}/mcp?connection=open`;
      const named = (url: string, mode: ApprovalMode) =>
        mode === "model" ? url : `${url}&elicitation_mode=${mode}`;

      for (const mode of others) {
        yield* refused(named(asks, mode));
        yield* refused(asks, mode);
        yield* refused(named(asks, "browser"), mode);
        const whoami = yield* ok(
          agent,
          Request.get(`/mcp/whoami?connection=open`).pipe(
            Request.bearerToken(yield* signedIn(open, mode)),
          ),
        );
        expect(whoami).toContain(`"mode":"${mode}"`);
      }

      const token = yield* signedIn(asks, "browser");
      const note = (message: string) => ({ path: "tools.notes.record", input: { message } });
      for (const address of ["/mcp?connection=asks", "/mcp?elicitation_mode=automatic"]) {
        const tool = yield* session(agent, token, address);
        const called = yield* paused(yield* tool("call", { calls: [note("called")] }));
        yield* paused(
          yield* tool("execute", {
            code: 'return await tools.notes.record({ message: "executed" });',
          }),
        );
        const resumed = yield* host.clock.fork(
          tool("resume", {
            requestId: called.requestId,
            response: { action: "accept", content: {} },
          }),
        );
        yield* host.clock.advance("25 seconds");
        yield* paused(yield* Fiber.join(resumed));
        expect(yield* written(admin, app)).not.toMatch(/called|executed/u);
      }

      const tool = yield* session(agent, yield* signedIn(open, "automatic"), "/mcp");
      yield* tool("call", { calls: [note("unasked")] });
      expect(yield* written(admin, app)).toContain("unasked");

      const key = yield* send(admin, Request.get("/mcp/whoami?connection=asks"));
      expect(key.status, key.text).toBe(403);
    }),
  "edits-keep-approval": () =>
    Effect.gen(function* () {
      const { admin, app, host } = yield* prepare;
      const { refused, signedIn } = yield* signIns(host);
      const saved = (text: string) => decode(Saved, text);
      const edited = yield* saved(
        yield* ok(
          admin,
          Request.bodyJsonUnsafe(Request.put(`${connections}/asks`), {
            name: "Renamed",
            apps: [],
            toolMode: "all-tools",
            approval: "client",
            policy: { apps: [], approval: "client" },
          }),
        ),
      );
      expect(edited).toMatchObject({ name: "Renamed", policy: { apps: [], approval: "browser" } });
      yield* refused(edited.url, "automatic");
      yield* signedIn(edited.url, "browser");

      const read = (id: string) => send(admin, Request.get(`${connections}/${id}`));
      expect(yield* saved((yield* read("asks")).text)).toEqual(edited);
      expect((yield* saved((yield* read("open")).text)).policy.approval).toBeUndefined();
      expect((yield* read("unknown")).status).toBe(404);

      const again = yield* saved(
        yield* ok(
          admin,
          Request.bodyJsonUnsafe(Request.post(connections), {
            id: "asks",
            name: "Asks",
            ...access(app),
          }),
        ),
      );
      expect(again.policy.approval).toBe("browser");

      const policies = [
        yield* ok(
          admin,
          Request.bodyJsonUnsafe(Request.put(`${connections}/open`), {
            name: "Open",
            apps: [],
            approval: "browser",
            policy: { apps: [], approval: "browser" },
          }),
        ),
        yield* ok(
          admin,
          Request.bodyJsonUnsafe(Request.post(connections), {
            id: "new",
            name: "New",
            apps: [],
            approval: "browser",
          }),
        ),
      ];
      for (const text of policies) {
        const { policy, url } = yield* saved(text);
        expect(policy).toEqual({ apps: [] });
        yield* signedIn(url, "automatic");
      }
    }),
});
