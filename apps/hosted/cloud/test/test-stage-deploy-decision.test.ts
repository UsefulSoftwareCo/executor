import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  deployEvictionDecision,
  evictionStillValid,
  testStageLimit,
  type TestStageLease,
} from "../src/contracts/test-stage-lifetime.ts";
import declarations from "./test-stage-deploy-decision.verifies.ts";

const home = "UsefulSoftwareCo/executor-next";
const previewOwnerOf = (number: number) => `GitHub PR preview: ${home}#${number}`;

const Kind = Schema.Literals([
  "own preview",
  "person's retained",
  "temporary",
  "planetscale preview",
]);
type Kind = typeof Kind.Type;

const leaseOf = (kind: Kind, index: number, createdAt: number): TestStageLease => {
  const number = index + 1;
  switch (kind) {
    case "own preview":
      return {
        slug: `pr-${number}`,
        owner: previewOwnerOf(number),
        createdAt,
        database: "neon",
        retention: "retained",
        background: "paused",
        expiresAt: null,
      };
    case "planetscale preview":
      return {
        slug: `pr-${number}`,
        owner: previewOwnerOf(number),
        createdAt,
        database: "planetscale",
        retention: "retained",
        background: "paused",
        expiresAt: null,
      };
    case "person's retained":
      return {
        slug: `stage-${number}`,
        owner: `person-${number}@example.test`,
        createdAt,
        database: "neon",
        retention: "retained",
        background: "active",
        expiresAt: null,
      };
    case "temporary":
      return {
        slug: `temp-${number}`,
        owner: `person-${number}@example.test`,
        createdAt,
        database: "neon",
        retention: "temporary",
        background: "active",
        expiresAt: createdAt + 1,
      };
  }
};
const evictable = (lease: TestStageLease) =>
  lease.retention === "temporary" ||
  (lease.database === "neon" &&
    /^pr-[1-9][0-9]*$/u.test(lease.slug) &&
    lease.owner === previewOwnerOf(Number(lease.slug.slice(3))));

const registryOf = (evictableCount: number, size: number, ages: ReadonlyArray<number>) =>
  Array.from({ length: size }, (_, index) =>
    leaseOf(
      index < evictableCount
        ? (["own preview", "temporary"] as const)[index % 2]!
        : (["person's retained", "planetscale preview"] as const)[index % 2]!,
      index,
      (ages[index % ages.length] ?? 0) * 1000 + index,
    ),
  );

const expectedChoice = (leases: ReadonlyArray<TestStageLease>, slug: string) => {
  const others = leases.filter((lease) => lease.slug !== slug);
  const needed = Math.max(0, others.length - (testStageLimit - 1));
  const evictions = others
    .filter(evictable)
    .toSorted((a, b) => a.createdAt - b.createdAt)
    .slice(0, needed);
  const kept =
    evictions.length < needed
      ? `${slug} needs ${needed} test stage${needed === 1 ? "" : "s"} evicted to stay within ${testStageLimit}, but ${evictions.length === 0 ? "no other registered stage is" : `only ${evictions.length} other registered stage${evictions.length === 1 ? " is" : "s are"}`} a PR preview or temporary stage, and eviction keeps every other stage.`
      : undefined;
  return { needed, evictions, kept };
};

const Registry = {
  evictable: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8 })),
  ages: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))).check(
    Schema.isBetweenLength(1, 12),
  ),
  size: Schema.Int.check(
    Schema.isBetween({ minimum: testStageLimit - 3, maximum: testStageLimit + 5 }),
  ),
};

tests(declarations, {
  "another-owner-cannot-take-a-preview": property(
    {
      kind: Kind,
      sameOwner: Schema.Boolean,
      owner: Schema.Literals(["someone@example.test", "a\nperson"]),
      name: Schema.Literals(["deploy", "plan"]),
    },
    ({ kind, sameOwner, owner, name }) =>
      Effect.sync(() => {
        const existing = leaseOf(kind, 41, 5);
        const deploying = sameOwner ? existing.owner : owner;
        const decision = deployEvictionDecision({
          name,
          slug: existing.slug,
          owner: deploying,
          existing,
          leases: [],
          noEvict: false,
        });
        const refused = existing.retention === "retained" && evictable(existing) && !sameOwner;
        if (refused)
          expect(decision).toEqual({
            refusal: `test-${existing.slug} is registered as ${existing.owner}, a PR preview that eviction may remove. Deploying it as ${deploying.replaceAll("\n", " ")} would leave that registration in place, so nothing was reserved, deployed or destroyed. Deploy under a new slug instead.`,
          });
        else
          expect(decision).toEqual({
            needed: 0,
            evictions: [],
            announcements: [],
            warning: undefined,
          });
      }),
    { runs: 40 },
  ),
  "no-evict-refuses-any-needed-eviction": property(
    { ...Registry, noEvict: Schema.Boolean },
    ({ evictable: count, ages, size, noEvict }) =>
      Effect.sync(() => {
        const leases = registryOf(count, size, ages);
        const slug = "stage-new";
        const { needed, evictions, kept } = expectedChoice(leases, slug);
        const decision = deployEvictionDecision({
          name: "deploy",
          slug,
          owner: "someone@example.test",
          existing: undefined,
          leases,
          noEvict,
        });
        if (noEvict && needed > 0)
          expect(decision).toEqual({
            refusal: `Deploying ${slug} would evict ${evictions.length} test stage${evictions.length === 1 ? "" : "s"} ${kept === undefined ? `to stay within ${testStageLimit}` : `and still go past ${testStageLimit}`}${evictions.length === 0 ? "" : `: ${evictions.map((stage) => `${stage.slug} (${stage.owner})`).join(", ")}`}. --no-evict refuses it, so nothing was reserved, deployed or destroyed. Destroy test stages you own, then deploy again.`,
          });
        else expect("refusal" in decision).toBe(false);
      }),
    { runs: 200 },
  ),
  "too-few-evictable-stages-are-said": property(
    { ...Registry, name: Schema.Literals(["deploy", "plan"]) },
    ({ evictable: count, ages, size, name }) =>
      Effect.sync(() => {
        const leases = registryOf(count, size, ages);
        const slug = "stage-new";
        const { needed, evictions, kept } = expectedChoice(leases, slug);
        const decision = deployEvictionDecision({
          name,
          slug,
          owner: "someone@example.test",
          existing: undefined,
          leases,
          noEvict: false,
        });
        expect(decision).toEqual({
          needed,
          evictions,
          announcements: evictions.map(
            (stage) =>
              `${name === "deploy" ? "Evicting" : "Deploying will evict"} the oldest evictable test stage, ${stage.slug} (${stage.owner}), to stay within ${testStageLimit}.`,
          ),
          warning:
            kept === undefined
              ? undefined
              : `${kept} ${name === "deploy" ? `Unless other stages leave the registry first, this deploy is projected to go over the limit of ${testStageLimit}.` : `A deploy is projected to go past the limit of ${testStageLimit}.`}`,
        });
      }),
    { runs: 200 },
  ),
  "a-changed-candidate-is-not-torn-down": property(
    {
      chosen: Schema.Literals(["own preview", "temporary"]),
      change: Schema.Literals([
        "nothing",
        "gone from the registry",
        "created again",
        "owner is a person",
        "owner is another preview",
        "database",
        "retention",
      ]),
    },
    ({ chosen, change }) =>
      Effect.sync(() => {
        const lease = leaseOf(chosen, 6, 100);
        const current: TestStageLease | undefined =
          change === "nothing"
            ? lease
            : change === "gone from the registry"
              ? undefined
              : change === "created again"
                ? { ...lease, createdAt: lease.createdAt + 1 }
                : change === "owner is a person"
                  ? { ...lease, owner: "person@example.test" }
                  : change === "owner is another preview"
                    ? { ...lease, owner: previewOwnerOf(8) }
                    : change === "database"
                      ? { ...lease, database: lease.database === "neon" ? "planetscale" : "neon" }
                      : lease.retention === "temporary"
                        ? { ...lease, retention: "retained", background: "paused", expiresAt: null }
                        : { ...lease, retention: "temporary", background: "active", expiresAt: 1 };
        expect([chosen, change, evictionStillValid(lease, current)]).toEqual([
          chosen,
          change,
          change === "nothing" || change === "gone from the registry",
        ]);
      }),
    { runs: 30 },
  ),
});
