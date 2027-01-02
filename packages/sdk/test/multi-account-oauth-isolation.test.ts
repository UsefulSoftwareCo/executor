import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Result } from "effect";
import { withOAuthCallbackHost, type OAuthCallbackHost } from "../testing/oauth-callbacks.ts";
import declarations from "./multi-account-oauth-isolation.verifies.ts";
import { OAuthReconnectRequired } from "../src/contracts/oauth.ts";
import { AccountId, StorageError } from "../src/contracts/shared.ts";
import { resolveWithDegraded, type InvocationSnapshot } from "../src/implementation/tools.ts";

const owner = "organization:multi-isolation";

const signInAccount = (host: OAuthCallbackHost) =>
  host
    .signIn({ owner })
    .pipe(
      Effect.flatMap((result) =>
        result.kind === "completed"
          ? Effect.succeed(result.account)
          : Effect.die(new Error(`Unexpected refusal: ${result.reason}`)),
      ),
    );

tests(declarations, {
  "many-slot-isolates-expired-account": property(
    {},
    () =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(3_600_000);
        yield* withOAuthCallbackHost((host) =>
          Effect.gen(function* () {
            host.server.tokensLast(3600);
            const healthy = yield* signInAccount(host);
            const expired = yield* signInAccount(host);

            expect(yield* Effect.result(host.checkSlot([healthy, expired], "many"))).toEqual(
              Result.succeed("ready"),
            );
            expect(yield* Effect.result(host.resolveSlot([healthy, expired], "many"))).toEqual(
              Result.succeed({
                resolved: [healthy, expired],
                degraded: [],
              }),
            );

            yield* host.sql`update executor_oauth_grants set status = 'reconnect' where id = ${expired}`;

            expect(yield* Effect.result(host.checkSlot([healthy, expired], "many"))).toEqual(
              Result.succeed("partial"),
            );
            expect(yield* Effect.result(host.resolveSlot([healthy, expired], "many"))).toEqual(
              Result.succeed({
                resolved: [healthy],
                degraded: [{ account: expired, tag: "OAuthReconnectRequired" }],
              }),
            );

            expect(yield* Effect.result(host.resolveSlot([expired, healthy], "many"))).toEqual(
              Result.succeed({
                resolved: [healthy],
                degraded: [{ account: expired, tag: "OAuthReconnectRequired" }],
              }),
            );

            const soleCheck = yield* host.checkSlot([expired], "many").pipe(Effect.flip);
            expect(soleCheck).toBeInstanceOf(OAuthReconnectRequired);
            expect((soleCheck as OAuthReconnectRequired).account).toBe(expired);

            const soleResolve = yield* host.resolveSlot([expired], "many").pipe(Effect.flip);
            expect(soleResolve).toBeInstanceOf(OAuthReconnectRequired);
            expect((soleResolve as OAuthReconnectRequired).account).toBe(expired);

            const oneCheck = yield* host.checkSlot([expired], "one").pipe(Effect.flip);
            expect(oneCheck).toBeInstanceOf(OAuthReconnectRequired);
            const oneResolve = yield* host.resolveSlot([expired], "one").pipe(Effect.flip);
            expect(oneResolve).toBeInstanceOf(OAuthReconnectRequired);

            yield* host.sql`update executor_oauth_grants set status = 'ready_oauth' where id = ${expired}`;
            yield* host.rewriteGrant(expired, (grant) => ({ ...grant, expiresAt: 1000 }));
            host.server.answerRenewals("unavailable");
            expect(yield* Effect.result(host.resolveSlot([healthy, expired], "many"))).toEqual(
              Result.succeed({
                resolved: [healthy],
                degraded: [{ account: expired, tag: "OAuthRenewalFailed" }],
              }),
            );

            const storageFailure = yield* resolveWithDegraded(
              {
                app: { id: "app_one", owner },
                version: { id: "ver_one" },
                scope: "user",
                selections: [
                  {
                    slot: "service",
                    required: {
                      scope: "user",
                      cardinality: "many",
                      definition: { name: "Service", auth: {} },
                    },
                    accounts: [
                      { id: AccountId.make(healthy), label: "Healthy" },
                      { id: AccountId.make(expired), label: "Expired" },
                    ],
                  },
                ],
              } as unknown as InvocationSnapshot,
              () => Effect.fail(new StorageError()),
              () => Effect.fail(new StorageError()),
            ).pipe(Effect.flip);
            expect(storageFailure).toBeInstanceOf(StorageError);
          }),
        ).pipe(Effect.provideService(Clock.Clock, clock.clock));
      }),
    { runs: 1 },
  ),
});
