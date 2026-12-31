import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { appDomainPasses } from "../src/implementation/app-domain-stack.ts";
import { makeDnsZone, makeObjectStorage, wildcard } from "../testing/dns-zone.ts";
import declarations from "./app-domain-passes.verifies.ts";

const team = (slug: string) => ({ id: `organization-of-${slug}`, slug });

tests(declarations, {
  "a-run-reads-the-dns-records-once": property(
    { count: Schema.Int.check(Schema.isBetween({ minimum: 1_001, maximum: 1_400 })) },
    ({ count }) =>
      Effect.gen(function* () {
        const zone = makeDnsZone();
        const storage = makeObjectStorage();
        const other = zone.add({
          name: wildcard("other"),
          type: "AAAA",
          content: "100::",
          proxied: true,
          ttl: 1,
          comment: "Made by hand",
        });
        const run = (teams: ReadonlyArray<ReturnType<typeof team>>, shared = false) =>
          Effect.gen(function* () {
            const before = { ...zone.seen };
            const passes = yield* appDomainPasses({
              ...zone.settings,
              teams,
              shared,
              storage,
            });
            yield* Effect.forEach(passes, (pass) => pass, { discard: true });
            return {
              groups: passes.length,
              lists: zone.seen.lists - before.lists,
              created: zone.seen.created - before.created,
              deleted: zone.seen.deleted - before.deleted,
            };
          }).pipe(Effect.provideService(FetchHttpClient.Fetch, zone.fetch));

        const teams = Array.from({ length: count }, (_, index) => team(`team-${index}`));
        expect(yield* run(teams)).toMatchObject({ groups: 3, created: count, deleted: 0 });
        expect(yield* run(teams)).toEqual({ groups: 3, lists: 1, created: 0, deleted: 0 });

        const next = [...teams.slice(2), team("renamed")];
        expect(yield* run(next)).toMatchObject({ created: 1, deleted: 2 });
        expect(zone.names()).toEqual(
          [...next.map(({ slug }) => wildcard(slug)), other.name].sort(),
        );

        expect(yield* run(next, true)).toMatchObject({ created: 1, deleted: 0 });
        expect(zone.names()).toContain(`*.${zone.settings.suffix}`);
        expect(yield* run(next, true)).toEqual({ groups: 3, lists: 1, created: 0, deleted: 0 });
        expect(yield* run(next)).toMatchObject({ created: 0, deleted: 1 });
      }).pipe(TestClock.withLive),
    { runs: 1 },
  ),
});
