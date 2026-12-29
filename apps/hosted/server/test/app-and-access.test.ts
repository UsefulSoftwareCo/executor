import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  accessHost,
  appId,
  appKinds,
  people,
  readNames,
  type Listing,
} from "../testing/app-and-access.ts";
import declarations from "./app-and-access.verifies.ts";

const Fault = Schema.Literals(["none", "none", "none", "none", "fails", "breaks"]);
const AnyListing = Schema.Struct({
  person: Schema.Literals(people),
  kind: Schema.Literals(appKinds),
  accounts: Schema.Boolean,
  first: Schema.Literals(readNames),
  faults: Schema.Struct({ app: Fault, access: Fault }),
});
const working = { app: "none", access: "none" } as const;
const everyListing = (listing: Pick<Listing, "first" | "faults">): ReadonlyArray<Listing> =>
  people.flatMap((person) =>
    appKinds.flatMap((kind) =>
      [true, false].map((accounts) => ({ person, kind, accounts, ...listing })),
    ),
  );
const named = (listing: Listing) =>
  `${listing.person}, ${listing.kind} app ${listing.accounts ? "with" : "without"} accounts, ${listing.first} read first`;

tests(declarations, {
  "both-reads-start-together": property(
    { first: Schema.Literals(readNames) },
    ({ first }, { setup: host }) =>
      Effect.gen(function* () {
        for (const listing of everyListing({ first, faults: working })) {
          const { together, statements } = yield* host.list(listing);
          expect(together, named(listing)).toEqual(["access", "app"]);
          expect(statements, named(listing)).toHaveLength(1);
        }
      }),
    { setup: accessHost, runs: 2 },
  ),
  "refuses-as-one-after-the-other": property(
    { listings: Schema.Array(AnyListing).check(Schema.isBetweenLength(40, 80)) },
    ({ listings }, { setup: host, reached }) =>
      Effect.gen(function* () {
        for (const listing of listings) {
          const { answer } = yield* host.list(listing);
          reached(answer.refused?._tag ?? Object.keys(answer)[0] ?? "nothing");
          expect(answer, named(listing)).toEqual(yield* host.inTurn(listing));
        }
      }),
    {
      setup: accessHost,
      runs: 3,
      mustReach: [
        "answered",
        "OrganizationForbidden",
        "AppNotFound",
        "AppNotDeployed",
        "StorageError",
        "broke",
      ],
      regressions: {
        "every person and app": {
          listings: readNames.flatMap((first) => everyListing({ first, faults: working })),
        },
        "every pair of faults": {
          listings: readNames.flatMap((first) =>
            (["everyone's", "private", "missing"] as const).flatMap((kind) =>
              (["none", "fails", "breaks"] as const).flatMap((app) =>
                (["none", "fails", "breaks"] as const).map((access) => ({
                  person: "member" as const,
                  kind,
                  accounts: true,
                  first,
                  faults: { app, access },
                })),
              ),
            ),
          ),
        },
      },
    },
  ),
  "a-refusal-names-no-hidden-app": property(
    { first: Schema.Literals(readNames), app: Fault },
    ({ first, app }, { setup: host }) =>
      Effect.gen(function* () {
        const seen = yield* Effect.forEach(
          everyListing({ first, faults: { app, access: "none" } }),
          (listing) => Effect.map(host.list(listing), (listed) => ({ listing, ...listed })),
        );
        expect(new Set(seen.flatMap(({ statements }) => statements)).size).toBe(1);
        if (app === "breaks") return;
        for (const { listing, answer } of seen) {
          if (listing.person === "left")
            expect(answer, named(listing)).toEqual({ refused: { _tag: "OrganizationForbidden" } });
          else if (listing.kind === "another owner's" || listing.kind === "missing")
            expect(answer, named(listing)).toEqual({
              refused: { _tag: "AppNotFound", app: appId(listing) },
            });
        }
      }),
    {
      setup: accessHost,
      runs: 2,
      regressions: {
        "the app is read first": { first: "app", app: "none" },
        "the access is read first": { first: "access", app: "none" },
        "the app cannot be read": { first: "app", app: "fails" },
      },
    },
  ),
  "leaves-no-read-running": property(
    { listings: Schema.Array(AnyListing).check(Schema.isBetweenLength(5, 15)) },
    ({ listings }, { setup: host }) =>
      Effect.gen(function* () {
        for (const listing of listings)
          for (const leave of [false, true]) {
            const { left } = yield* host.list(listing, leave);
            expect(left, `${named(listing)}${leave ? ", given up" : ""}`).toEqual([]);
          }
      }),
    {
      setup: accessHost,
      runs: 3,
      regressions: {
        "a read that breaks first": {
          listings: readNames.map((first) => ({
            person: "member",
            kind: "everyone's",
            accounts: true,
            first,
            faults: { app: "none", access: "none", [first]: "breaks" },
          })),
        },
      },
    },
  ),
});
