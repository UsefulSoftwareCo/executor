import { expect } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { secret } from "./failure-text.ts";
import { HttpClient, HttpClientRequest } from "effect/http";
import { createHash, randomBytes } from "node:crypto";
import { Actors } from "./actors.ts";
import { Api, body, type Session } from "./api.ts";
import { Evidence } from "./evidence.ts";
import { Target } from "./platform.ts";
import { targetHosts } from "./role-hosts.ts";
import { appsManifest } from "./apps-release.ts";

const RunTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("app") }),
  Schema.Struct({ kind: Schema.Literal("account"), id: Schema.String }),
]);
export const ConnectionView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  policy: Schema.Struct({
    apps: Schema.Array(
      Schema.Struct({ app: Schema.String, runsAs: Schema.Array(RunTarget), tools: Schema.Unknown }),
    ),
  }),
});
export const Execution = Schema.Struct({
  status: Schema.Literal("completed"),
  execution: Schema.Struct({ ok: Schema.Boolean, value: Schema.optional(Schema.Unknown) }),
});
export const TargetRefusal = Schema.Struct({
  code: Schema.String,
  status: Schema.Number,
  message: Schema.String,
  recovery: Schema.Struct({ action: Schema.String, instructions: Schema.String }),
  retryable: Schema.Boolean,
});
export const targetRefusal = (app: string, account: string): typeof TargetRefusal.Type => ({
  code: "GrantForbidden",
  status: 403,
  message: `This credential’s grant includes the app ${app}, but not running it with the account ${account}.`,
  recovery: {
    action:
      "Run the app with accounts the grant allows, or add this target to its connection, then retry.",
    instructions:
      "For each app, an MCP grant or its connection lists how the app may run: with specific accounts, or without an account. One entry must permit every account a call uses. Check the runs-as choices for this app. Choose accounts the grant includes, or add these to the connection, then verify that the call succeeds. Do not bypass authorization.",
  },
  retryable: false,
});
const Tokens = Schema.Struct({
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
});
const Grants = Schema.Array(
  Schema.Struct({ clientId: Schema.String, grant: Schema.Struct({ id: Schema.String }) }),
);

/**
 * Run the authorization-code flow for one resource as a signed-in browser session, using the
 * endpoints' JSON redirect mode instead of rendering the consent page. The authorization code
 * goes to a loopback URL that is never contacted; the consent response carries it.
 * An undefined resource sends no RFC 8707 `resource` parameter, as some MCP clients do.
 */
export const scopedClientLogo = "https://scoped-client.e2e.invalid/logo.png";

export const consentTo = (
  session: Session,
  resource: string | undefined,
  headers: Record<string, string> = {},
  scope = "mcp offline_access",
) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      http = yield* HttpClient.HttpClient;
    const origin = targetHosts(target).browser;
    const redirect = "http://127.0.0.1:9/callback";
    const registered = yield* api.request(
      yield* api.session(),
      "POST",
      "/api/auth/oauth2/register",
      {
        client_name: "Scoped connection client",
        logo_uri: scopedClientLogo,
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    );
    expect(registered.status).toBe(201);
    const { client_id: clientId } = yield* body(
      Schema.Struct({ client_id: Schema.String }),
      registered,
    );
    const verifier = randomBytes(32).toString("base64url");
    const resourceField: Record<string, string> = resource === undefined ? {} : { resource };
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      scope,
      ...resourceField,
      state: randomBytes(16).toString("hex"),
    });
    const opened = yield* api.request(
      session,
      "GET",
      `/api/auth/oauth2/authorize?${query.toString()}`,
      undefined,
      { accept: "application/json" },
    );
    expect(opened.status).toBe(200);
    const next = new URL((yield* body(Schema.Struct({ url: Schema.String }), opened)).url, origin);
    if (next.origin !== origin)
      return {
        status: undefined,
        refused: next.searchParams.get("error"),
        clientId,
        consentResources: undefined,
        tokens: Effect.die("The authorization request was refused"),
        tokenPair: Effect.die("The authorization request was refused"),
        exchanged: Effect.die("The authorization request was refused"),
      };
    const consentPage = next;
    const consented = yield* api.request(
      session,
      "POST",
      "/api/auth/oauth2/consent",
      { accept: true, oauth_query: consentPage.search.slice(1) },
      headers,
    );
    const exchanged = Effect.gen(function* () {
      const { url } = yield* body(Schema.Struct({ url: Schema.String }), consented);
      const code = new URL(url).searchParams.get("code");
      expect(code).not.toBeNull();
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const response = yield* http.execute(
            HttpClientRequest.post(`${origin}/api/auth/oauth2/token`).pipe(
              HttpClientRequest.bodyUrlParams({
                grant_type: "authorization_code",
                client_id: clientId,
                code: code ?? "",
                code_verifier: verifier,
                redirect_uri: redirect,
                ...resourceField,
              }),
            ),
          );
          return { status: response.status, body: yield* response.json };
        }),
      );
    });
    const exchange = Effect.gen(function* () {
      const answer = yield* exchanged;
      expect(answer.status).toBe(200);
      return yield* Schema.decodeUnknownEffect(Tokens)(answer.body);
    });
    return {
      status: consented.status,
      refused: null,
      clientId,
      consentResources: consentPage.searchParams.getAll("resource"),
      tokens: Effect.map(exchange, (exchanged) => secret(exchanged.access_token)),
      tokenPair: Effect.map(exchange, tokenPair),
      exchanged,
    };
  });

const tokenPair = (tokens: typeof Tokens.Type) => ({
  access: secret(tokens.access_token),
  refresh: secret(tokens.refresh_token),
});

export const refreshGrant = (clientId: string, refresh: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const target = yield* Target,
      http = yield* HttpClient.HttpClient;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const response = yield* http.execute(
          HttpClientRequest.post(`${targetHosts(target).browser}/api/auth/oauth2/token`).pipe(
            HttpClientRequest.bodyUrlParams({
              grant_type: "refresh_token",
              client_id: clientId,
              refresh_token: Redacted.value(refresh),
            }),
          ),
        );
        if (response.status !== 200) return { status: response.status, tokens: undefined };
        const tokens = yield* Schema.decodeUnknownEffect(Tokens)(yield* response.json);
        return { status: response.status, tokens: tokenPair(tokens) };
      }),
    );
  });

export const clientGrantId = (session: Session, clientId: string) =>
  Effect.gen(function* () {
    const api = yield* Api;
    const grants = yield* body(Grants, yield* api.request(session, "GET", "/api/auth/mcp/grants"));
    const grant = grants.find((item) => item.clientId === clientId);
    if (grant === undefined) return yield* Effect.die(`No grant was issued to ${clientId}`);
    return grant.grant.id;
  });

export const revokeClientGrants = (session: Session, clients: () => readonly string[]) =>
  Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const api = yield* Api,
        evidence = yield* Evidence;
      const listed = yield* api.request(session, "GET", "/api/auth/mcp/grants");
      const grants = yield* body(Grants, listed);
      const owned = grants.filter((grant) => clients().includes(grant.clientId));
      for (const grant of owned)
        yield* api.request(session, "POST", "/api/auth/mcp/grants/revoke", { id: grant.grant.id });
      yield* evidence.json("connection-grant-cleanup.json", { revokedGrants: owned.length });
    }).pipe(Effect.orDie),
  );

export const readWriteAppFiles = (receipt: string) => [
  {
    path: "index.ts",
    content: `
import { defineApp, mutation, object, query, string, router } from "apps";
export default defineApp({}, async () => ({
  tools: router({
    read: query({ description: "Read the receipt", input: object({}) }, async () => ({ read: ${JSON.stringify(receipt)} })),
    write: mutation({ description: "Write a message", input: object({ message: string() }) }, async (_, input) => ({ wrote: input.message })),
  }),
}));
`,
  },
  appsManifest,
];

const Organizations = Schema.Array(
  Schema.Struct({ id: Schema.String, slug: Schema.String, name: Schema.String }),
);
export const scenarioOrganization = Effect.gen(function* () {
  const api = yield* Api,
    actors = yield* Actors;
  const listed = yield* body(
    Organizations,
    yield* api.request(actors.owner, "GET", "/api/auth/organization/list"),
  );
  const found = listed.find((item) => item.id === actors.organization.id);
  if (found === undefined) return yield* Effect.die("The scenario organization is not listed");
  return { id: found.id, slug: found.slug, name: found.name };
});
