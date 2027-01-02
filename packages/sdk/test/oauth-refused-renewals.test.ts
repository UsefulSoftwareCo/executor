import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests, type ClockControl } from "@executor-js/lab";
import { Clock, Effect, Schema, Struct } from "effect";
import {
  withOAuthCallbackHost,
  xTokenAddress,
  currentCallback,
  scopesSupported,
  service,
  type OAuthCallbackHost,
  type OAuthCallbackHostOptions,
} from "../testing/oauth-callbacks.ts";
import declarations from "./oauth-refused-renewals.verifies.ts";
import { FirstPartyOAuthClient, OAuthReconnectRequired } from "../src/contracts/oauth.ts";
import { AccountId } from "../src/contracts/shared.ts";
import { certainFailures } from "../src/implementation/through-outage.ts";
import { resolve, resolveForRun, type InvocationSnapshot } from "../src/implementation/tools.ts";

interface TimedHost extends OAuthCallbackHost {
  readonly advance: ClockControl["advance"];
}
const timedHost = <A, E>(
  use: (host: TimedHost) => Effect.Effect<A, E>,
  options?: OAuthCallbackHostOptions,
) =>
  Effect.gen(function* () {
    const clock = yield* makeControlledClock(3_600_000);
    return yield* withOAuthCallbackHost(
      (host) => use({ ...host, advance: clock.advance }),
      options,
    ).pipe(Effect.provideService(Clock.Clock, clock.clock));
  });
const owner = "organization:refused";
const connected = (
  host: TimedHost,
  input: Partial<Parameters<OAuthCallbackHost["signIn"]>[0]> = {},
) =>
  host
    .signIn({ owner, ...input })
    .pipe(
      Effect.flatMap((result) =>
        result.kind === "completed"
          ? Effect.succeed(result)
          : Effect.die(new Error(`The service refused the sign-in: ${result.reason}`)),
      ),
    );
const renewals = (host: TimedHost) =>
  host.server.tokenRequests().filter((request) => request.grant === "refresh_token").length;
const run = (host: TimedHost, account: string, rejected = false) =>
  Effect.gen(function* () {
    const before = renewals(host);
    const result = yield* host.run(account, rejected).pipe(
      Effect.match({
        onSuccess: () => ({ outcome: "ready" }),
        onFailure: (error) => {
          const { _tag, reason, refused } = error as {
            readonly _tag: string;
            readonly reason?: string;
            readonly refused?: string;
          };
          return { outcome: [_tag, reason ?? refused].filter(Boolean).join(" ") };
        },
      }),
    );
    return { ...result, asked: renewals(host) - before };
  });
const signInState = (host: TimedHost, account: string) =>
  host.executor.accounts
    .signIn({ owner, account } as never)
    .pipe(Effect.map((state) => Struct.omit(state, ["credentialsFingerprint"])));
const hourly = (host: TimedHost, account: string, hours: number, rejected = false) =>
  Effect.forEach(Array.from({ length: hours }), () =>
    Effect.andThen(host.advance("1 hour"), run(host, account, rejected)),
  );

const workflowReads = (host: TimedHost, account: string) =>
  Effect.forEach(["user", "app"] as const, (scope) =>
    resolveForRun(
      {
        app: { id: "app_one", owner },
        selections: [{ slot: "team", required: { scope }, accounts: [{ id: account }] }],
      } as unknown as InvocationSnapshot,
      (() => host.run(account)) as never,
    ).pipe(
      certainFailures,
      Effect.match({
        onSuccess: () => "ready",
        onFailure: (error) =>
          (error as { readonly _tag: string })._tag === "WorkflowFailure" ? "ended" : "may pass",
      }),
    ),
  );

const operator = Schema.decodeUnknownSync(FirstPartyOAuthClient)({
  id: "service",
  label: "Operator for Service",
  server: { authorizationUrl: `${service}/authorize`, tokenUrl: `${service}/token` },
  clientId: "operator-client",
  tokenEndpointAuthMethod: "none",
  defaultScopes: scopesSupported,
  placement: { hosts: ["mcp.service.test"] },
});

const stillTried = { outcome: "OAuthRenewalFailed renewal_rejected", asked: 1 };

tests(declarations, {
  "refused-for-a-day-pauses": property(
    { answer: Schema.Literals(["client rejected", "address missing", "address removed"]) },
    ({ answer }) =>
      timedHost((host) =>
        Effect.gen(function* () {
          const reason = answer === "client rejected" ? "client_rejected" : "address_gone";
          const first = answer === "client rejected" ? "client_rejected" : "incompatible_response";
          const { account } = yield* connected(host);
          const saved = yield* host.grant(account);
          host.server.answerRenewals(answer);
          expect(yield* hourly(host, account, 24)).toEqual(
            Array.from({ length: 24 }, () => ({
              outcome: `OAuthRenewalFailed ${first}`,
              asked: 1,
            })),
          );
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });

          const refused = { outcome: `OAuthReconnectRequired ${reason}` };
          expect(yield* hourly(host, account, 13)).toEqual(
            Array.from({ length: 13 }, (_, hour) => ({
              ...refused,
              asked: hour % 6 === 0 ? 1 : 0,
            })),
          );
          expect(yield* signInState(host, account)).toEqual({ state: "reconnect", reason });
          expect(yield* host.grant(account)).toMatchObject({
            refreshToken: saved.refreshToken,
            fields: saved.fields,
          });

          host.server.answerRenewals("accepted");
          expect(yield* run(host, account)).toEqual({ ...refused, asked: 0 });
          yield* host.advance("6 hours");
          expect(yield* run(host, account)).toEqual({ outcome: "ready", asked: 1 });
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });
          host.server.answerRenewals(answer);
          expect(yield* hourly(host, account, 2)).toEqual([
            { outcome: `OAuthRenewalFailed ${first}`, asked: 1 },
            { outcome: `OAuthRenewalFailed ${first}`, asked: 1 },
          ]);
        }),
      ),
    {
      runs: 1,
      regressions: {
        "client rejected": { answer: "client rejected" },
        "address missing": { answer: "address missing" },
        "address removed": { answer: "address removed" },
      },
    },
  ),
  "refused-token-asks-to-reconnect": property(
    {},
    () =>
      timedHost((host) =>
        Effect.gen(function* () {
          host.server.advertise({ token: xTokenAddress });
          const { account, client } = yield* connected(host);
          const saved = yield* host.grant(account);
          host.server.answerRenewals("token refused");
          expect(yield* hourly(host, account, 24)).toEqual(
            Array.from({ length: 24 }, () => stillTried),
          );
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });

          const askedToReconnect = { outcome: "OAuthReconnectRequired" };
          expect(yield* hourly(host, account, 13)).toEqual(
            Array.from({ length: 13 }, (_, hour) => ({
              ...askedToReconnect,
              asked: hour % 6 === 0 ? 1 : 0,
            })),
          );
          expect(yield* signInState(host, account)).toEqual({ state: "reconnect" });
          expect(yield* host.grant(account)).toMatchObject({
            refreshToken: saved.refreshToken,
            fields: saved.fields,
            refusals: { reason: "client_rejected", tokenRefused: true },
          });

          host.server.answerRenewals("accepted");
          expect(yield* run(host, account)).toEqual({ ...askedToReconnect, asked: 0 });
          yield* host.advance("6 hours");
          expect(yield* run(host, account)).toEqual({ outcome: "ready", asked: 1 });
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });

          host.server.answerRenewals("token refused");
          expect((yield* hourly(host, account, 26)).at(-1)).toEqual({
            ...askedToReconnect,
            asked: 0,
          });
          const registrations = host.server.registrations();
          expect(yield* connected(host, { account })).toMatchObject({ account, client });
          expect(host.server.registrations()).toBe(registrations);
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });
          expect(yield* run(host, account)).toEqual({ outcome: "ready", asked: 0 });
        }),
      ),
    { runs: 1 },
  ),
  "workflows-wait-for-a-kept-sign-in": property(
    { answer: Schema.Literals(["client rejected", "address missing", "token refused"]) },
    ({ answer }) =>
      timedHost((host) =>
        Effect.gen(function* () {
          if (answer === "token refused") host.server.advertise({ token: xTokenAddress });
          const { account } = yield* connected(host);
          host.server.answerRenewals(answer);
          yield* hourly(host, account, 26);
          expect((yield* run(host, account)).outcome).toContain("OAuthReconnectRequired");
          expect(yield* workflowReads(host, account)).toEqual(["may pass", "may pass"]);
          host.server.answerRenewals("sign-in ended");
          yield* host.advance("6 hours");
          expect(yield* workflowReads(host, account)).toEqual(["ended", "ended"]);
          host.server.answerRenewals("accepted");
          yield* host.advance("6 hours");
          expect(yield* workflowReads(host, account)).toEqual(["ended", "ended"]);
        }),
      ),
    {
      runs: 1,
      regressions: {
        "client rejected": { answer: "client rejected" },
        "address missing": { answer: "address missing" },
        "token refused": { answer: "token refused" },
      },
    },
  ),
  "workflows-wait-for-a-missing-client": property(
    { refreshes: Schema.Boolean },
    ({ refreshes }) => {
      const clients = [operator];
      return timedHost(
        (host) =>
          Effect.gen(function* () {
            host.server.addClient(operator.clientId, [currentCallback]);
            const { account, client } = yield* connected(host);
            expect(client).toBe(operator.clientId);
            if (!refreshes)
              yield* host.rewriteGrant(account, ({ refreshToken: _gone, ...kept }) => kept);
            clients.length = 0;
            yield* host.advance("2 hours");
            expect((yield* run(host, account)).outcome).toBe("OAuthReconnectRequired");
            const waits = refreshes ? "may pass" : "ended";
            expect(yield* workflowReads(host, account)).toEqual([waits, waits]);
            clients.push(operator);
            expect((yield* run(host, account)).outcome).toBe(
              refreshes ? "ready" : "OAuthReconnectRequired",
            );
          }),
        { hosts: ["mcp.service.test"], firstPartyClients: clients },
      );
    },
    {
      runs: 1,
      regressions: {
        "can be renewed": { refreshes: true },
        "cannot be renewed": { refreshes: false },
      },
    },
  ),
  "briefly-refused-token-recovers": property(
    {},
    () =>
      timedHost((host) =>
        Effect.gen(function* () {
          host.server.advertise({ token: xTokenAddress });
          const { account } = yield* connected(host);
          yield* host.advance("1 hour");
          host.server.answerRenewals("token refused");
          const meanwhile = yield* Effect.forEach(
            ["5 minutes", "5 minutes", "5 minutes"] as const,
            (later) =>
              Effect.all([
                run(host, account),
                signInState(host, account).pipe(Effect.map(({ state }) => state)),
              ]).pipe(Effect.tap(() => host.advance(later))),
          );
          expect(meanwhile).toEqual(meanwhile.map(() => [stillTried, "saved"]));
          host.server.answerRenewals("accepted");
          expect(yield* run(host, account)).toEqual({ outcome: "ready", asked: 1 });
          expect(yield* host.grant(account)).not.toHaveProperty("refusals");

          host.server.answerRenewals("token refused");
          expect(yield* hourly(host, account, 24)).toEqual(
            Array.from({ length: 24 }, () => stillTried),
          );
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });
        }),
      ),
    { runs: 1 },
  ),
  "similar-refusals-never-pause": property(
    { difference: Schema.Literals(["other words", "another service"]) },
    ({ difference }) =>
      timedHost((host) =>
        Effect.gen(function* () {
          if (difference === "other words") host.server.advertise({ token: xTokenAddress });
          const { account } = yield* connected(host);
          host.server.answerRenewals(
            difference === "other words" ? "request refused" : "token refused",
          );
          expect(yield* hourly(host, account, 30)).toEqual(
            Array.from({ length: 30 }, () => stillTried),
          );
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });
        }),
      ),
    {
      runs: 1,
      regressions: {
        "other words": { difference: "other words" },
        "another service": { difference: "another service" },
      },
    },
  ),
  "passing-failures-never-pause": property(
    { answer: Schema.Literals(["unavailable", "rate limited", "unreadable"]) },
    ({ answer }) =>
      timedHost((host) =>
        Effect.gen(function* () {
          const { account } = yield* connected(host);
          host.server.answerRenewals(answer);
          for (const { outcome, asked } of yield* hourly(host, account, 30)) {
            expect(outcome).toContain("OAuthRenewalFailed");
            expect(asked).toBe(1);
          }
          host.server.answerRenewals("client rejected");
          yield* hourly(host, account, 24);
          host.server.answerRenewals(answer);
          yield* hourly(host, account, 1);
          host.server.answerRenewals("client rejected");
          for (const { outcome, asked } of yield* hourly(host, account, 24)) {
            expect(outcome).toBe("OAuthRenewalFailed client_rejected");
            expect(asked).toBe(1);
          }
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });
        }),
      ),
    {
      runs: 1,
      regressions: {
        unavailable: { answer: "unavailable" },
        "rate limited": { answer: "rate limited" },
        unreadable: { answer: "unreadable" },
      },
    },
  ),
  "working-token-is-kept": property(
    {},
    () =>
      timedHost((host) =>
        Effect.gen(function* () {
          host.server.tokensLast(30 * 24 * 3600);
          const { account } = yield* connected(host);
          host.server.answerRenewals("client rejected");
          const reported = yield* hourly(host, account, 26, true);
          expect(reported.at(-1)).toEqual({
            outcome: "OAuthReconnectRequired client_rejected",
            asked: 0,
          });
          expect(yield* run(host, account)).toEqual({ outcome: "ready", asked: 0 });
          expect(yield* signInState(host, account)).toMatchObject({ state: "saved" });
        }),
      ),
    { runs: 1 },
  ),
  "refused-client-is-replaced": property(
    {},
    () =>
      timedHost((host) =>
        Effect.gen(function* () {
          const registered = yield* connected(host);
          host.server.answerRenewals("client rejected");
          yield* hourly(host, registered.account, 25);
          host.server.forgetClient(registered.client);
          const again = yield* host.signIn({ owner, account: registered.account });
          expect(again).toMatchObject({ kind: "completed", account: registered.account });
          expect(again.kind === "completed" && again.client).not.toBe(registered.client);
          expect(
            (yield* host.storedClients(owner)).map(({ automatic_key }) => automatic_key !== null),
          ).toEqual([false, true]);
          expect(yield* run(host, registered.account)).toEqual({ outcome: "ready", asked: 0 });

          const client = { clientId: "entered-by-hand", clientSecret: "entered-secret" };
          host.server.addClient(client.clientId, ["https://executor.test/api/oauth/callback"]);
          const entered = yield* connected(host, { owner: "organization:entered", client });
          yield* hourly(host, entered.account, 25);
          const registrations = host.server.registrations();
          const kept = yield* connected(host, {
            owner: "organization:entered",
            account: entered.account,
          });
          expect(kept.client).toBe(client.clientId);
          expect(host.server.registrations()).toBe(registrations);
        }),
      ),
    { runs: 1 },
  ),
  "shared-account-says-why": property(
    { refused: Schema.Literals(["client_rejected", "address_gone"]) },
    ({ refused }) =>
      Effect.gen(function* () {
        const account = AccountId.make("acc_shared");
        const linkedAs = (scope: "app" | "user") =>
          resolve(
            {
              app: { id: "app_one", owner },
              selections: [{ slot: "team", required: { scope }, accounts: [{ id: account }] }],
            } as unknown as InvocationSnapshot,
            () => Effect.fail(new OAuthReconnectRequired({ account, refused })),
          ).pipe(
            Effect.flip,
            Effect.map((error) => error as OAuthReconnectRequired),
          );
        const own = yield* linkedAs("user");
        const shared = yield* linkedAs("app");
        expect(own.appRequirement).toBeUndefined();
        expect(shared.appRequirement).toBe("team");
        expect(shared.message).toBe(
          `${own.message} The app uses this account for everyone, so someone who can edit the app must reconnect it.`,
        );
        expect(shared.recovery.action).toBe(
          refused === "address_gone"
            ? "Ask someone who can edit this app to check the token address in its sign-in settings, then reconnect the account."
            : "Ask someone who can edit this app to reconnect the app’s account from its Accounts tab.",
        );
      }),
    {
      runs: 1,
      regressions: {
        "client rejected": { refused: "client_rejected" },
        "address gone": { refused: "address_gone" },
      },
    },
  ),
});
