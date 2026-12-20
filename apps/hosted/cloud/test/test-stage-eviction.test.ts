import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  isEvictableTestStage,
  stagesToEvict,
  testStageLimit,
  type TestStageLease,
} from "../src/contracts/test-stage-lifetime.ts";
import declarations from "./test-stage-eviction.verifies.ts";

const home = "UsefulSoftwareCo/executor-next";

const Slug = Schema.Literals([
  "preview",
  "preview with a leading zero",
  "preview numbered zero",
  "preview with a suffix",
  "other",
]);
const Owner = Schema.Literals([
  "its own preview",
  "another repository's preview",
  "another number's preview",
  "its own preview with a trailing space",
  "a person",
]);
const Entry = Schema.Struct({
  slug: Slug,
  owner: Owner,
  retention: Schema.Literals(["temporary", "retained"]),
  database: Schema.Literals(["neon", "planetscale"]),
  createdAt: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 })),
});
type Entry = typeof Entry.Type;

const slugOf = (entry: Entry, index: number) => {
  const number = index + 1;
  switch (entry.slug) {
    case "preview":
      return { slug: `pr-${number}`, number };
    case "preview with a leading zero":
      return { slug: `pr-0${number}`, number };
    case "preview numbered zero":
      return { slug: index === 0 ? "pr-0" : `stage-${number}`, number };
    case "preview with a suffix":
      return { slug: `pr-${number}-b`, number };
    case "other":
      return { slug: `stage-${number}`, number };
  }
};

const ownerOf = (entry: Entry, number: number) => {
  switch (entry.owner) {
    case "its own preview":
      return `GitHub PR preview: ${home}#${number}`;
    case "another repository's preview":
      return `GitHub PR preview: UsefulSoftwareCo/executor#${number}`;
    case "another number's preview":
      return `GitHub PR preview: ${home}#${number + 1}`;
    case "its own preview with a trailing space":
      return `GitHub PR preview: ${home}#${number} `;
    case "a person":
      return `person-${number}@example.test`;
  }
};

const leaseOf = (entry: Entry, index: number): TestStageLease => {
  const { slug, number } = slugOf(entry, index);
  const owner = ownerOf(entry, number);
  const createdAt = entry.createdAt * 100 + index;
  return entry.retention === "temporary"
    ? {
        slug,
        owner,
        createdAt,
        database: entry.database,
        retention: "temporary",
        background: "active",
        expiresAt: createdAt + 1,
      }
    : {
        slug,
        owner,
        createdAt,
        database: entry.database,
        retention: "retained",
        background: "paused",
        expiresAt: null,
      };
};

const evictable = (lease: TestStageLease) => {
  if (lease.retention === "temporary") return true;
  const match = /^pr-([1-9][0-9]*)$/u.exec(lease.slug);
  return (
    match !== null &&
    lease.database === "neon" &&
    lease.owner === `GitHub PR preview: ${home}#${match[1]}`
  );
};

tests(declarations, {
  "only-evictable-stages-oldest-first": property(
    {
      entries: Schema.Array(Entry).check(Schema.isBetweenLength(1, 24)),
      registered: Schema.Int.check(
        Schema.isBetween({ minimum: testStageLimit - 4, maximum: testStageLimit + 6 }),
      ),
      deploying: Schema.Literals(["a new slug", "a registered stage"]),
      pick: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
    },
    ({ entries, registered, deploying, pick }) =>
      Effect.sync(() => {
        const leases = Array.from({ length: registered }, (_, index) =>
          leaseOf(entries[index % entries.length]!, index),
        );
        const slug = deploying === "a new slug" ? "stage-new" : leases[pick % leases.length]!.slug;
        for (const lease of leases)
          expect([lease.slug, lease.owner, isEvictableTestStage(lease)]).toEqual([
            lease.slug,
            lease.owner,
            evictable(lease),
          ]);
        const others = leases.filter((lease) => lease.slug !== slug);
        const needed = Math.max(0, others.length - (testStageLimit - 1));
        const chosen = stagesToEvict(leases, slug);
        expect(chosen.needed).toBe(needed);
        const oldestEvictable = others
          .filter(evictable)
          .toSorted((a, b) => a.createdAt - b.createdAt)
          .slice(0, needed);
        expect(chosen.evictions.map((lease) => lease.slug)).toEqual(
          oldestEvictable.map((lease) => lease.slug),
        );
        expect(chosen.evictions.length).toBeLessThanOrEqual(needed);
        expect(chosen.evictions.some((lease) => lease.slug === slug)).toBe(false);
        expect(chosen.evictions.every(evictable)).toBe(true);
      }),
    { runs: 80 },
  ),
});
