import * as NodeServices from "@effect/platform-node/NodeServices";
import { Clock, Effect, FileSystem, Layer, Redacted, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { ServerConfig } from "../src/contracts/config.ts";
import { makeLocalAuth, sessionCookie } from "../src/implementation/auth.ts";
import { localDatabase } from "../src/implementation/local-database.ts";
import { makeLocalMcpOAuth } from "../src/implementation/mcp-oauth.ts";

const port = 4788;
const origin = `http://127.0.0.1:${port}`;
const Approvals = Schema.Array(Schema.Struct({ id: Schema.String }));

const lists = (directory: string) =>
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
    const request = new Request(`${origin}/api/auth/oauth2/get-consents`, {
      headers: { host: `127.0.0.1:${port}`, origin, cookie },
    });
    const answered = yield* oauth.handler.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request),
      ),
      Effect.map((response) => HttpServerResponse.toWeb(response)),
    );
    const approvals = yield* Effect.promise(async (): Promise<unknown> => answered.json()).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Approvals)),
    );
    const ids = Effect.map(oauth.agents, (agents) => agents.map(({ id }) => id));
    return { approvals, agents: yield* ids, again: yield* ids };
  }).pipe(Effect.scoped, Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()));

const connected = (count: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const [table, fields] of [
      ["oauthClient", `'clientId', 'client-' || n, 'name', 'Agent ' || n, 'redirectUris', '[]'`],
      [
        "mcpGrant",
        `'clientId', 'client-' || n, 'resource', 'local', 'policy', '{"kind":"all"}', 'revoked', false`,
      ],
      [
        "oauthConsent",
        `'clientId', 'client-' || n, 'referenceId', 'mcpGrant-' || n,
          'scopes', '["mcp","offline_access"]', 'resources', '["${origin}/mcp"]'`,
      ],
      [
        "oauthRefreshToken",
        `'clientId', 'client-' || n, 'referenceId', 'mcpGrant-' || n, 'token', 'token-' || n,
          'scopes', '["mcp","offline_access"]', 'expiresAt', now() + interval '1 day'`,
      ],
    ] as const)
      yield* sql.unsafe(
        `insert into "${table}" select (jsonb_populate_record(null::"${table}", jsonb_build_object(
            'id', '${table}-' || n, 'userId', (select id from "user" limit 1),
            'createdAt', now(), 'updatedAt', now(), ${fields}))).*
          from generate_series(1, $1::int) n`,
        [count],
      );
  });

export const listsWith = (count: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    yield* lists(directory);
    yield* connected(count).pipe(
      Effect.provide(Layer.fresh(localDatabase(`${directory}/mcp-auth.pglite`))),
      Effect.scoped,
    );
    return yield* lists(directory);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie);
