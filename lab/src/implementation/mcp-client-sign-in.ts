import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

const step = (name: string, holds: boolean, detail: string) =>
  holds ? Effect.void : Effect.die(new Error(`MCP client sign-in, ${name}: ${detail}`));

const redirect = "http://127.0.0.1:9876/callback";
const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);

export const signInMcpClient = (
  agent: HttpClient.HttpClient,
  person: HttpClient.HttpClient,
  options: { readonly baseUrl: string; readonly organization: string; readonly resource: string },
) =>
  Effect.gen(function* () {
    const registered = yield* agent.execute(
      HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/api/auth/oauth2/register"), {
        client_name: "Test MCP client",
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
            state: "test-state",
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
    yield* step(
      "ask for approval",
      page.headers["location"]?.includes("/mcp/authorize?") === true,
      `answered ${page.status}`,
    );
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
    yield* step("approve", consent.status === 200, consented);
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
    yield* step("exchange the code", token.status === 200, issued);
    return (yield* decode(
      Schema.Struct({ access_token: Schema.RedactedFromValue(Schema.String) }),
      issued,
    )).access_token;
  });
