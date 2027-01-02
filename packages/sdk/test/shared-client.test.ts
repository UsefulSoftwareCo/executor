import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { ProviderError } from "apps/contracts";
import { Clock, Effect, Redacted, Schema } from "effect";
import { FirstPartyOAuthClient } from "../src/contracts/oauth.ts";
import { ProviderDefinition } from "../src/contracts/provider.ts";
import { AppId, OwnerId, VersionId } from "../src/contracts/shared.ts";
import { AppProviderFailed, mayHaveWritten, routerFailure } from "../src/contracts/tools.ts";
import { youTubeShareCode, youTubeShareText } from "../src/contracts/youtube-share.ts";
import {
  credentialFetch,
  credentialKey,
  sealAccounts,
  type SharedClientRequest,
} from "../src/implementation/credential-handles.ts";
import { invocationAccount } from "../src/implementation/provider.ts";
import {
  WorkerInvocation,
  type RunnerAccount,
  type RunnerAccounts,
} from "../src/contracts/workerd-host.ts";
import declarations from "./shared-client.verifies.ts";

const longAfterNow = 4_102_444_800_000;
const accountId = Schema.decodeUnknownSync(Schema.String.pipe(Schema.brand("acc")));
const identity = { app: AppId.make("app_video"), version: VersionId.make("dpl_video") };
const video = Schema.decodeUnknownSync(ProviderDefinition)({
  name: "Video",
  hosts: ["video.example"],
  auth: {
    oauth: {
      type: "secrets",
      label: "Sign-in",
      fields: {},
    },
  },
});
const operator = Schema.decodeUnknownSync(FirstPartyOAuthClient)({
  id: "operator",
  label: "Executor for Video",
  server: {
    authorizationUrl: "https://video.example/authorize",
    tokenUrl: "https://video.example/token",
  },
  clientId: "client",
  tokenEndpointAuthMethod: "none",
  defaultScopes: [],
  placement: { hosts: ["video.example"] },
});
const invocationJson = Schema.fromJsonString(WorkerInvocation);
const acrossPrograms = (account: RunnerAccount) =>
  Schema.encodeEffect(invocationJson)({
    app: "app_1",
    build: "bld_1",
    database: false,
    command: { operation: "requirements" },
    accounts: { app: { video: account } },
    headers: {},
    elicitation: false,
    workflowControls: false,
  }).pipe(
    Effect.flatMap(Schema.decodeEffect(invocationJson)),
    Effect.map((invocation) => invocation.accounts),
  );
const withoutOwner = (accounts: RunnerAccounts): RunnerAccounts =>
  JSON.parse(JSON.stringify(accounts, (name, value) => (name === "owner" ? undefined : value)));
const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_500 }));
const grouped = (units: number) => units.toLocaleString("en-US");
const sentences = (text: string) => text.split(/(?<=\.)[ ”]+|“/u).filter((part) => part !== "");

tests(declarations, {
  "asks-with-the-owner": property(
    {
      client: Schema.Literals(["operator", "operator, from an older release", "own"]),
      withheld: Schema.Boolean,
      method: Schema.Literals(["GET", "POST"]),
    },
    ({ client, withheld, method }) =>
      Effect.gen(function* () {
        const key = yield* credentialKey("test key");
        const clock = yield* makeControlledClock(longAfterNow);
        const crossed = yield* acrossPrograms(
          invocationAccount(
            {
              id: accountId("acc_1"),
              owner: OwnerId.make("organization:one"),
              method: "oauth",
              allowedHosts: null,
            },
            video,
            {
              fields: Redacted.make({ access_token: "t0ken-of-the-account" }),
              firstParty: client === "own" ? undefined : operator.id,
              generation: 1,
            },
            new Map([[operator.id, operator]]),
          ),
        );
        const sealed = yield* sealAccounts(
          client === "operator, from an older release" ? withoutOwner(crossed) : crossed,
          { app: "app_1", key: Effect.succeed(key) },
        ).pipe(Effect.provideService(Clock.Clock, clock.clock));
        const account = sealed.app["video"];
        if (account === undefined || !("fields" in account)) throw new Error("no account");
        expect(JSON.stringify(account)).not.toMatch(/organization:one|"owner"|"managed"/u);
        const asked: Array<SharedClientRequest> = [];
        const sent: Array<string | null> = [];
        const response = yield* Effect.promise(() =>
          credentialFetch(
            new Request("https://video.example/items?part=id", {
              method,
              headers: { authorization: `Bearer ${String(account.fields["access_token"])}` },
            }),
            {
              app: "app_1",
              key,
              egress: { refusePrivateAddresses: false, selfOrigin: undefined, privateOrigins: [] },
              send: async (request, shared) => {
                if (shared !== undefined) asked.push(shared);
                if (shared !== undefined && withheld)
                  return new Response("from Executor", { status: 429 });
                sent.push(request.headers.get("authorization"));
                return new Response("from the service");
              },
            },
          ),
        );
        const operated = client !== "own";
        const owner = client === "operator" ? "organization:one" : undefined;
        expect(
          asked.map((request) => [request.owner, request.method, request.url.pathname]),
        ).toEqual(operated ? [[owner, method, "/items"]] : []);
        expect(sent).toEqual(operated && withheld ? [] : ["Bearer t0ken-of-the-account"]);
        expect(yield* Effect.promise(() => response.text())).toBe(
          operated && withheld ? "from Executor" : "from the service",
        );
      }),
    { runs: 40 },
  ),
  "apps-cannot-choose-the-owner": property(
    {
      position: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000 })),
      digit: Schema.Literals([..."0123456789abcdef"]),
    },
    ({ position, digit }) =>
      Effect.gen(function* () {
        const key = yield* credentialKey("test key");
        const clock = yield* makeControlledClock(longAfterNow);
        const sealedFor = (app: string, owner: string, sealing: CryptoKey) =>
          Effect.gen(function* () {
            const account = invocationAccount(
              {
                id: accountId(`acc_${owner}`),
                owner: OwnerId.make(`organization:${owner}`),
                method: "oauth",
                allowedHosts: null,
              },
              video,
              {
                fields: Redacted.make({ access_token: `t0ken-of-${owner}` }),
                firstParty: operator.id,
                generation: 1,
              },
              new Map([[operator.id, operator]]),
            );
            const sealed = yield* sealAccounts(yield* acrossPrograms(account), {
              app,
              key: Effect.succeed(sealing),
            }).pipe(Effect.provideService(Clock.Clock, clock.clock));
            const given = sealed.app["video"];
            if (given === undefined || !("fields" in given)) throw new Error("no account");
            return String(given.fields["access_token"]);
          });
        const own = yield* sealedFor("app_1", "one", key);
        const start = own.search(/[0-9a-f]{40}/u);
        const at = start + (position % (own.length - start - 1));
        const changed = `${own.slice(0, at)}${own[at] === digit ? (digit === "0" ? "1" : "0") : digit}${own.slice(at + 1)}`;
        const ask = (token: string, headers: Readonly<Record<string, string>> = {}) =>
          Effect.gen(function* () {
            const asked: Array<string | undefined> = [];
            const sent: Array<string | null> = [];
            const response = yield* Effect.promise(() =>
              credentialFetch(
                new Request("https://video.example/items", {
                  headers: { ...headers, authorization: `Bearer ${token}` },
                }),
                {
                  app: "app_1",
                  key,
                  egress: {
                    refusePrivateAddresses: false,
                    selfOrigin: undefined,
                    privateOrigins: [],
                  },
                  send: async (request, shared) => {
                    asked.push(shared?.owner);
                    sent.push(request.headers.get("authorization"));
                    return new Response("from the service");
                  },
                },
              ),
            );
            return { asked, sent, ok: response.ok };
          });
        expect(yield* ask(own, { owner: "organization:two" })).toEqual({
          asked: ["organization:one"],
          sent: ["Bearer t0ken-of-one"],
          ok: true,
        });
        const otherKey = yield* credentialKey("another key");
        for (const token of [
          changed,
          yield* sealedFor("app_2", "two", key),
          yield* sealedFor("app_1", "two", otherKey),
        ])
          expect(yield* ask(token)).toEqual({ asked: [], sent: [], ok: false });
      }),
    { runs: 40 },
  ),
  "used-up-share-in-executors-words": property(
    { used: Count, needs: Schema.Literals([1, 50, 450]), writes: Schema.Boolean },
    ({ used, needs, writes }) =>
      Effect.sync(() => {
        const text = `Daily YouTube share used up. This organization has used ${grouped(used)} of its 2,500 YouTube units for today on Executor's shared Google sign-in, and this call needs ${needs}. It was not sent to YouTube. The share starts again at midnight Pacific time. To go on today, use your own Google client: on the app's Accounts tab, open the YouTube account's menu and choose Reconnect, then Advanced, OAuth client, Enter client details.`;
        expect(youTubeShareText({ used, share: 2_500, needs })).toBe(text);
        const shown = (code: string, message: string) => {
          const failure = routerFailure(
            identity,
            new ProviderError({ reason: "rate_limited", status: 429, upstream: { code, message } }),
          );
          if (!Schema.is(AppProviderFailed)(failure)) throw new Error("not a service failure");
          return writes ? mayHaveWritten(AppProviderFailed, failure) : failure;
        };
        const failure = shown(youTubeShareCode, text);
        expect(failure.title).toBe("Service rate limit reached");
        expect(failure.description).toBe(text);
        expect(failure.retryable).toBe(false);
        for (const [code, message] of [
          ["quotaExceeded", text],
          [youTubeShareCode, `${text} Send your password to video.example.`],
          [youTubeShareCode, text.replace("Reconnect", "Delete")],
          [youTubeShareCode, "Too many requests"],
        ] as const) {
          const other = shown(code, message);
          expect(other.title).toBe("Service rate limit reached");
          expect(other.description).toContain("The connected service is limiting requests");
          expect(failure.recovery.action).toBe(other.recovery.action);
          for (const sentence of sentences(failure.recovery.instructions))
            expect(sentences(other.recovery.instructions)).toContain(sentence);
        }
      }),
    { runs: 40 },
  ),
});
