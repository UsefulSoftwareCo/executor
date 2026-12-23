import { Effect, Layer, Redacted, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient } from "effect/http";
import { pgliteLayer } from "fumadb-effect/pglite";
import {
  isFirstPartyGrant,
  OAuthGrant,
  type OAuthRenewalAnswer,
  type OAuthRenewals,
} from "../src/contracts/oauth.ts";
import type { ProviderDefinition } from "../src/contracts/provider.ts";
import { AccountId, AppId, OwnerId, ProviderId } from "../src/contracts/shared.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeOAuth } from "../src/implementation/oauth.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";

const Input = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.String,
    vendor: Schema.String,
    relay: Schema.String,
    seed: Schema.Boolean,
    sends: Schema.Boolean,
    rejections: Schema.Int,
  }),
);

const account = AccountId.make("acc_renewed");
const owner = OwnerId.make("organization:one");
const provider = ProviderId.make("prv_vendor");

const relayed = (origin: string, sends: boolean): OAuthRenewals => {
  const post = (path: string, body: unknown) =>
    fetch(`${origin}${path}`, { method: "POST", body: JSON.stringify(body) }).then((response) =>
      response.json(),
    );
  return {
    sends,
    reach: (id) => Effect.tryPromise(() => post("/reach", { id })).pipe(Effect.asVoid),
    exchange: ({ id, key, request }) =>
      Effect.tryPromise(async () => {
        const answer = (await post("/exchange", { id, key: [...key], request })) as Omit<
          OAuthRenewalAnswer,
          "body"
        > & { readonly body: ReadonlyArray<number> };
        return { ...answer, body: Uint8Array.from(answer.body) };
      }),
    settle: (renewal) => Effect.tryPromise(() => post("/settle", renewal)).pipe(Effect.asVoid),
  };
};

const main = Effect.gen(function* () {
  const input = yield* Schema.decodeUnknownEffect(Input)(process.argv[2]);
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  const db = database(storage);
  const credentials = yield* aesGcmCredentials(
    Redacted.make("7".repeat(64)),
    globalThis.crypto as Crypto,
  );
  const definition: ProviderDefinition = {
    name: "Vendor",
    auth: {
      oauth: {
        type: "oauth2",
        discover: input.vendor,
        response: {
          type: "object",
          properties: { access_token: { type: "string" } },
          required: ["access_token"],
        },
      },
    },
  } as unknown as ProviderDefinition;
  if (input.seed) {
    yield* storage.migrate;
    const fields = { access_token: "access-0" };
    yield* db.create("providers", { id: provider, definition: definition as never });
    yield* db.create("accounts", {
      id: account,
      owner,
      provider,
      method: "oauth",
      label: "Default",
      description: null,
      encryptedCredentials: yield* credentials.encrypt(account, Redacted.make(fields)),
      credentialGeneration: 0,
      createdAt: new Date(),
    } as never);
    yield* db.create("oauthGrants", {
      id: account,
      encrypted: yield* credentials.encrypt(
        account,
        Redacted.make({
          server: {
            issuer: input.vendor,
            authorization_endpoint: `${input.vendor}/authorize`,
            token_endpoint: `${input.vendor}/token`,
          },
          client: { client_id: "client", token_endpoint_auth_method: "none" },
          refreshToken: "refresh-0",
          response: {
            type: "object",
            properties: { access_token: { type: "string" } },
            required: ["access_token"],
          },
          expiresAt: 1,
          fields,
        }),
      ),
      status: "ready_seeded",
      updatedAt: new Date(),
    });
  } else
    yield* db.updateMany("oauthGrants", {
      where: (b) => b("id", "=", account),
      set: { updatedAt: new Date(Date.now() - 60_000) },
    });
  const oauth = makeOAuth(db, credentials, yield* hostCrypto, {
    httpClient: yield* HttpClient.HttpClient,
    clientName: "Executor",
    urlPolicy: { allowPrivateHosts: true, allowLoopbackHttp: true } as never,
    renewals: relayed(input.relay, input.sends),
  });
  const stored = yield* db.findFirst("accounts", { where: (b) => b("id", "=", account) });
  if (stored === null) return yield* Effect.die("the account is missing");
  const resolve = oauth.resolveSelected(
    { kind: "run", app: { id: AppId.make("app_one"), owner } },
    [{ account: stored, provider: definition, user: true, appUses: [] }] as never,
    Effect.succeed(undefined),
  );
  yield* Effect.all([resolve, resolve], { concurrency: "unbounded" });
  const saved = Effect.gen(function* () {
    const row = yield* db.findFirst("oauthGrants", { where: (b) => b("id", "=", account) });
    if (row === null) return yield* Effect.die("the grant is missing");
    const grant = yield* credentials
      .decrypt(account, Redacted.make(row.encrypted))
      .pipe(Effect.map(Redacted.value), Effect.flatMap(Schema.decodeUnknownEffect(OAuthGrant)));
    return { status: row.status, grant };
  });
  for (let rejection = 0; rejection < input.rejections; rejection++)
    yield* oauth.renewRejected(
      { kind: "run", app: { id: AppId.make("app_one"), owner } },
      stored as never,
      definition,
      (yield* saved).grant.fields,
    );
  const { status, grant } = yield* saved;
  if (grant.grant === "client_credentials" || isFirstPartyGrant(grant))
    return yield* Effect.die("the grant changed kind");
  return {
    status: status.split("_")[0],
    access: grant.fields["access_token"],
    refresh: grant.refreshToken,
  };
}).pipe(
  Effect.catch((error) => Effect.succeed({ failed: String((error as { _tag?: string })._tag) })),
  Effect.flatMap((result) =>
    Effect.sync(() => process.stdout.write(`result:${JSON.stringify(result)}\n`)),
  ),
);

const { data } = JSON.parse(process.argv[2] ?? "{}") as { readonly data: string };
await Effect.runPromise(
  main.pipe(
    Effect.provide(
      Layer.mergeAll(
        pgliteLayer({ dataDir: data }),
        SecureRandom.layerWebCrypto,
        Digest.layerWebCrypto,
        FetchHttpClient.layer,
      ),
    ),
  ),
);
process.exit(0);
