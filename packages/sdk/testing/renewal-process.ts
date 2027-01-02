import { readFile } from "node:fs/promises";
import { Clock, Duration, Effect, Layer, Redacted, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient } from "effect/http";
import { TestClock } from "effect/testing";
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
import { stalledStatus } from "./renewal-stall.ts";

const Input = Schema.fromJsonString(
  Schema.Struct({
    data: Schema.String,
    emptyCluster: Schema.String,
    vendor: Schema.String,
    relay: Schema.String,
    seed: Schema.Boolean,
    sends: Schema.Boolean,
    rejections: Schema.Int,
    later: Schema.Int,
  }),
);

const account = AccountId.make("acc_renewed");
const owner = OwnerId.make("organization:one");
const provider = ProviderId.make("prv_vendor");

const pollMs = 100;
const stalled = Symbol("stalled");
const relayed = (origin: string, sends: boolean, clock: TestClock.TestClock): OAuthRenewals => {
  const outwaited = Effect.gen(function* () {
    for (let second = 0; second < 60; second++) yield* clock.adjust("1 second");
    return yield* Effect.die("The renewal still waits for a stalled relay after a minute.");
  });
  const ask = async (path: string, body: unknown) => {
    const response = await fetch(`${origin}${path}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return response.status === stalledStatus ? stalled : ((await response.json()) as unknown);
  };
  const post = (path: string, body: unknown) =>
    Effect.tryPromise(() => ask(path, body)).pipe(
      Effect.flatMap((answer) => (answer === stalled ? outwaited : Effect.succeed(answer))),
    );
  return {
    sends,
    reach: (id) => post("/reach", { id }).pipe(Effect.asVoid),
    exchange: ({ id, key, request }) =>
      post("/exchange", { id, key: [...key], request }).pipe(
        Effect.map((received) => {
          const answer = received as Omit<OAuthRenewalAnswer, "body"> & {
            readonly body: ReadonlyArray<number>;
          };
          return { ...answer, body: Uint8Array.from(answer.body) };
        }),
      ),
    settle: (renewal) => post("/settle", renewal).pipe(Effect.asVoid),
  };
};

const renew = Effect.fnUntraced(function* (input: typeof Input.Type, clock: TestClock.TestClock) {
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
    renewals: relayed(input.relay, input.sends, clock),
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
});

const input = Schema.decodeUnknownSync(Input)(process.argv[2]);
const main = Effect.gen(function* () {
  const started = (yield* TestClock.withLive(Clock.currentTimeMillis)) + input.later;
  yield* TestClock.setTime(started);
  const clock = yield* TestClock.testClockWith(Effect.succeed);
  const result = yield* renew(input, clock).pipe(
    Effect.catch((error) => Effect.succeed({ failed: String((error as { _tag?: string })._tag) })),
    Effect.provideService(Clock.Clock, {
      ...clock,
      sleep: (duration) =>
        Duration.toMillis(duration) <= pollMs
          ? clock.withLive(Effect.sleep(duration))
          : clock.sleep(duration),
    }),
  );
  const waited = (yield* Clock.currentTimeMillis) - started;
  process.stdout.write(`result:${JSON.stringify({ result, waited })}\n`);
});

const cluster = input.seed
  ? { loadDataDir: new Blob([await readFile(input.emptyCluster)]) }
  : undefined;
await Effect.runPromise(
  main.pipe(
    Effect.provide(
      Layer.mergeAll(
        pgliteLayer({ dataDir: input.data, ...cluster }),
        SecureRandom.layerWebCrypto,
        Digest.layerWebCrypto,
        FetchHttpClient.layer,
      ).pipe(Layer.provideMerge(TestClock.layer({ warningDelay: "1 hour" }))),
    ),
  ),
);
process.exit(0);
