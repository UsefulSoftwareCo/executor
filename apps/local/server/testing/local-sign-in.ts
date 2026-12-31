import * as NodeServices from "@effect/platform-node/NodeServices";
import { ConnectionId } from "@executor-js/mcp-auth";
import { Clock, Effect, FileSystem, Layer, Redacted, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { makeLocalAuth, sessionCookie } from "../src/implementation/auth.ts";
import { localDatabase } from "../src/implementation/local-database.ts";
import { makeLocalMcpOAuth } from "../src/implementation/mcp-oauth.ts";
import { ServerConfig } from "../src/contracts/config.ts";

const port = 4788;
const origin = `http://127.0.0.1:${port}`;
const connection = "saved";
const resource = `${origin}/mcp?connection=${connection}`;
const redirect = "http://127.0.0.1:9876/callback";
const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

const Issued = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.String,
  expires_in: Schema.Number,
});
type Issued = typeof Issued.Type;

const running = (directory: string) =>
  Effect.gen(function* () {
    const config = yield* Schema.decodeUnknownEffect(ServerConfig)({
      directory,
      port,
      apiKey: "k".repeat(32),
      encryptionKey: "0".repeat(64),
    });
    const pairing = yield* makeLocalAuth(globalThis.crypto, directory, config.encryptionKey);
    const oauth = yield* makeLocalMcpOAuth(config, pairing, globalThis.crypto);
    const { token } = yield* pairing.issue();
    const { session } = yield* pairing.exchange(token);
    const cookie = `${sessionCookie(config)}=${Redacted.value(session)}`;
    const send = (path: string, body?: URLSearchParams | object, signedIn = false) =>
      Effect.gen(function* () {
        const form = body instanceof URLSearchParams;
        const request = new Request(`${origin}/api/auth${path}`, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            host: `127.0.0.1:${port}`,
            origin,
            accept: "application/json",
            ...(body === undefined || form ? {} : { "content-type": "application/json" }),
            ...(signedIn ? { cookie } : {}),
          },
          ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body) }),
        });
        const answered = yield* oauth.handler.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(request),
          ),
        );
        return HttpServerResponse.toWeb(answered);
      });
    const read = (response: Response) =>
      Effect.promise(async (): Promise<Record<string, unknown>> => response.json());
    const tokens = (form: Record<string, string>) =>
      send("/oauth2/token", new URLSearchParams(form)).pipe(
        Effect.flatMap(read),
        Effect.flatMap(Schema.decodeUnknownEffect(Issued)),
      );
    const save = Schema.decodeUnknownEffect(ConnectionId)(connection).pipe(
      Effect.flatMap((id) =>
        oauth.connections.create({ id, name: connection, policy: { apps: [] } }),
      ),
    );
    const connect = Effect.gen(function* () {
      const { client_id } = yield* send("/oauth2/register", {
        client_name: "Local client",
        redirect_uris: [redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }).pipe(Effect.flatMap(read));
      const client = String(client_id);
      const query = new URLSearchParams({
        client_id: client,
        redirect_uri: redirect,
        response_type: "code",
        scope: "mcp offline_access",
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "local",
        resource,
      });
      const page = yield* send(`/oauth2/authorize?${query}`).pipe(Effect.flatMap(read));
      const consented = yield* send(
        "/oauth2/consent",
        {
          accept: true,
          oauth_query: new URL(String(page["url"]), origin).search.slice(1),
        },
        true,
      ).pipe(Effect.flatMap(read));
      const access = yield* tokens({
        grant_type: "authorization_code",
        client_id: client,
        redirect_uri: redirect,
        code: new URL(String(consented["url"])).searchParams.get("code") ?? "",
        code_verifier: verifier,
        resource,
      });
      return { client, access };
    });
    const renew = (client: string, from: Issued, more: Readonly<Record<string, string>> = {}) =>
      tokens({
        grant_type: "refresh_token",
        client_id: client,
        refresh_token: from.refresh_token,
        ...more,
      });
    const reaches = (access: Issued) =>
      oauth
        .authenticate(new Headers({ authorization: `Bearer ${access.access_token}` }))
        .pipe(Effect.match({ onFailure: ({ _tag }) => _tag, onSuccess: () => "works" }));
    const revoke = Schema.decodeUnknownEffect(ConnectionId)(connection).pipe(
      Effect.flatMap(oauth.connections.revoke),
    );
    return { save, connect, renew, reaches, revoke };
  });

export type LocalSignIn = Effect.Success<ReturnType<typeof running>>;

const installed = (directory: string) => ({
  running: <A, E, R>(use: (local: LocalSignIn) => Effect.Effect<A, E, R>) =>
    running(directory).pipe(
      Effect.flatMap(use),
      Effect.scoped,
      Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
    ),
  stopped: (statement: string) =>
    Effect.flatMap(SqlClient.SqlClient, (sql) => sql.unsafe(statement)).pipe(
      Effect.provide(Layer.fresh(localDatabase(`${directory}/mcp-auth.pglite`))),
      Effect.scoped,
    ),
});

export const localSignIn = <A, E, R>(
  use: (local: ReturnType<typeof installed>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* use(installed(yield* fs.makeTempDirectoryScoped()));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
