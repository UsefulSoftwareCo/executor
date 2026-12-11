import { expect } from "@effect/vitest";
import { property, settled, tests } from "@executor-js/lab";
import type { AccountId } from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { setupHosted, withHosted } from "./oauth-obo-access-harness.ts";
import declarations from "./oauth-obo-access.verifies.ts";

const exchanging = { grant: Schema.Literals(["token_exchange", "jwt_bearer"]) };

tests(declarations, {
  "cross-user-subject-account-refused": property(
    exchanging,
    (method, { setup }) =>
      withHosted(setup, method, (host) =>
        Effect.gen(function* () {
          const own = yield* host.connected("alice", "identity");
          const anothers = yield* host.connected("bob", "identity");
          const connected = yield* host.accounts;
          const wakeups = host.wakeups.count;

          expect(
            yield* settled(host.connect("alice", "shared", { subjectAccount: own })),
          ).toMatchObject({ _tag: "RequirementMismatch", scope: "app", reason: "subject_account" });
          expect(
            yield* settled(host.connect("alice", "personal", { subjectAccount: anothers })),
          ).toMatchObject({ _tag: "OrganizationForbidden" });
          expect(
            yield* settled(
              host.connect("alice", "personal", { subjectAccount: own, credential: "bearer" }),
            ),
          ).toMatchObject({ reason: "subject_token_endpoint_untrusted" });
          expect(yield* host.accounts).toEqual(connected);
          expect(host.wakeups.count).toBe(wakeups);

          expect(
            yield* settled(host.connect("alice", "personal", { subjectAccount: own })),
          ).toMatchObject({ status: "completed" });
          expect(host.wakeups.count).toBe(wakeups + 1);
        }),
      ),
    { setup: setupHosted, runs: 4 },
  ),

  "organization-client-saved-once-for-members": property(
    exchanging,
    (method, { setup }) =>
      withHosted(setup, method, (host) =>
        Effect.gen(function* () {
          const own = yield* host.connected("alice", "identity");
          yield* host.connected("bob", "identity");
          const offered = (credential?: "bearer") =>
            Effect.map(host.setup("alice", credential), (options) => ({
              clients: options.clients.map((client) => client.id),
              subjectAccounts:
                "subjectAccounts" in options
                  ? options.subjectAccounts?.map((account) => account.id)
                  : undefined,
            }));
          const organizationClient = { clientId: "org-client", clientSecret: "org-secret" };

          expect(yield* offered()).toEqual({ clients: [], subjectAccounts: [own] });
          expect(yield* settled(host.registerClient("alice", organizationClient))).toMatchObject({
            _tag: "OrganizationForbidden",
          });
          const shared = yield* host.registerClient("admin", organizationClient);
          yield* host.registerClient("admin", { clientId: "public-client" });
          const kept = yield* host.registerClient("admin", {
            clientId: "admin-client",
            clientSecret: "admin-secret",
            audience: "private",
          });

          expect(yield* offered()).toEqual({ clients: [shared], subjectAccounts: [own] });
          expect(yield* offered("bearer")).toEqual({
            clients: [shared],
            subjectAccounts: undefined,
          });
          expect(
            yield* settled(
              host.connect("alice", "personal", { subjectAccount: own, client: kept }),
            ),
          ).toMatchObject({ _tag: "OrganizationForbidden" });

          expect(
            yield* settled(
              host.connect("alice", "personal", { subjectAccount: own, client: shared }),
            ),
          ).toMatchObject({ status: "completed" });
          expect(host.clientsSeen.at(-1)).toBe(
            `Basic ${Buffer.from("org-client:org-secret").toString("base64")}`,
          );
        }),
      ),
    { setup: setupHosted, runs: 2 },
  ),

  "reconnect-offers-no-cycle": property(
    exchanging,
    (method, { setup }) =>
      withHosted(setup, method, (host) =>
        Effect.gen(function* () {
          const own = yield* host.connected("alice", "identity");
          yield* host.connected("bob", "identity");
          const first = yield* host.connected("alice", "personal", own);
          const second = yield* host.connected("alice", "personal", first);
          const offered = (reconnect?: AccountId) =>
            Effect.map(host.setup("alice", "session", reconnect), (options) =>
              "subjectAccounts" in options
                ? options.subjectAccounts?.map((account) => account.id)
                : undefined,
            );

          expect(yield* offered()).toEqual([own, first, second].toSorted());
          expect(yield* offered(first)).toEqual([own]);
          expect(yield* offered(second)).toEqual([own, first].toSorted());
        }),
      ),
    { setup: setupHosted, runs: 2 },
  ),

  "user-removal-removes-dependents-first": property(
    { ...exchanging, chained: Schema.Literals([1, 2, 3]), dependentsListedFirst: Schema.Boolean },
    ({ chained, dependentsListedFirst, ...method }, { setup }) =>
      withHosted(setup, method, (host) =>
        Effect.gen(function* () {
          const kept = yield* host.connected("bob", "identity");
          const chain = [yield* host.connected("alice", "identity")];
          for (const _ of Array.from({ length: chained }))
            chain.push(yield* host.connected("alice", "personal", chain.at(-1)));

          expect(
            yield* settled(
              host.removePersonalAccounts(
                "alice",
                dependentsListedFirst ? chain.toReversed() : chain,
              ),
            ),
          ).toBeUndefined();
          expect(yield* host.accounts).toEqual([kept]);
        }),
      ),
    {
      setup: setupHosted,
      runs: 6,
      regressions: {
        subjectListedFirst: {
          grant: "token_exchange",
          chained: 2,
          dependentsListedFirst: false,
        },
      },
    },
  ),
});
