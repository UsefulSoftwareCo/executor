import { Schema } from "effect";
import { previewHomeRepository, previewOwner } from "./pr-preview-selection.ts";

export const TestStageSlug = Schema.String.check(
  Schema.makeFilter((value) => /^[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?$/.test(value), {
    message: "A test stage slug is 1-42 lowercase letters, digits and hyphens",
  }),
);

export const testStageLifetimeMilliseconds = 3 * 60 * 60 * 1000;
export const testStageCleanupLeadMilliseconds = 15 * 60 * 1000;
export const testStageDeployMilliseconds = 30 * 60 * 1000;

const identity = {
  slug: TestStageSlug,
  owner: Schema.NonEmptyString,
  createdAt: Schema.Number,
  database: Schema.Literals(["neon", "planetscale"]),
};
export const TestStageLease = Schema.Union([
  Schema.Struct({
    ...identity,
    retention: Schema.Literal("temporary"),
    background: Schema.Literal("active"),
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    ...identity,
    retention: Schema.Literal("retained"),
    background: Schema.Literals(["active", "paused"]),
    expiresAt: Schema.Null,
  }),
]);
export type TestStageLease = typeof TestStageLease.Type;
export const testStageCleanupAt = (lease: TestStageLease) =>
  lease.expiresAt === null ? null : lease.expiresAt - testStageCleanupLeadMilliseconds;
export const isTestStageDue = (lease: TestStageLease, now: number) => {
  const deadline = testStageCleanupAt(lease);
  return deadline !== null && now >= deadline;
};
export const canDeployTestStage = (lease: TestStageLease, now: number) => {
  const deadline = testStageCleanupAt(lease);
  return deadline === null || now + testStageDeployMilliseconds <= deadline;
};
export const testStageLimit = 80;
export const isEvictableTestStage = (lease: TestStageLease) => {
  if (lease.retention === "temporary") return true;
  const number = Number(/^pr-([1-9][0-9]*)$/u.exec(lease.slug)?.[1]);
  return (
    Number.isSafeInteger(number) &&
    lease.database === "neon" &&
    lease.owner === previewOwner(previewHomeRepository, number)
  );
};
export const stagesToEvict = (leases: readonly TestStageLease[], slug: string) => {
  const others = leases.filter((lease) => lease.slug !== slug);
  const needed = Math.max(0, others.length - testStageLimit + 1);
  return {
    needed,
    evictions: others
      .filter(isEvictableTestStage)
      .toSorted((a, b) => a.createdAt - b.createdAt)
      .slice(0, needed),
  };
};
export const oneLine = (text: string) => text.replaceAll(/[\r\n]+/gu, " ");
export const evictionStillValid = (chosen: TestStageLease, lease: TestStageLease | undefined) =>
  lease === undefined ||
  !(
    lease.createdAt !== chosen.createdAt ||
    lease.owner !== chosen.owner ||
    lease.database !== chosen.database ||
    lease.retention !== chosen.retention ||
    !isEvictableTestStage(lease)
  );
export const deployEvictionDecision = (input: {
  readonly name: "deploy" | "plan";
  readonly slug: string;
  readonly owner: string;
  readonly existing: TestStageLease | undefined;
  readonly leases: readonly TestStageLease[];
  readonly noEvict: boolean;
  readonly evictionRefusedBy?: string;
}) => {
  const { name, existing } = input;
  if (
    existing !== undefined &&
    existing.retention === "retained" &&
    isEvictableTestStage(existing) &&
    input.owner !== existing.owner
  )
    return {
      refusal: `test-${input.slug} is registered as ${oneLine(existing.owner)}, a PR preview that eviction may remove. Deploying it as ${oneLine(input.owner)} would leave that registration in place, so nothing was reserved, deployed or destroyed. Deploy under a new slug instead.`,
    } as const;
  const { needed, evictions } =
    existing === undefined ? stagesToEvict(input.leases, input.slug) : { needed: 0, evictions: [] };
  const kept =
    evictions.length < needed
      ? `${input.slug} needs ${needed} test stage${needed === 1 ? "" : "s"} evicted to stay within ${testStageLimit}, but ${evictions.length === 0 ? "no other registered stage is" : `only ${evictions.length} other registered stage${evictions.length === 1 ? " is" : "s are"}`} a PR preview or temporary stage, and eviction keeps every other stage.`
      : undefined;
  const refusedBy = input.noEvict ? "--no-evict refuses it" : input.evictionRefusedBy;
  if (refusedBy !== undefined && needed > 0)
    return {
      refusal: `Deploying ${input.slug} would evict ${evictions.length} test stage${evictions.length === 1 ? "" : "s"} ${kept === undefined ? `to stay within ${testStageLimit}` : `and still go past ${testStageLimit}`}${evictions.length === 0 ? "" : `: ${evictions.map((stage) => `${stage.slug} (${oneLine(stage.owner)})`).join(", ")}`}. ${refusedBy}, so nothing was reserved, deployed or destroyed. Destroy test stages you own, then deploy again.`,
    } as const;
  return {
    needed,
    evictions,
    announcements: evictions.map(
      (stage) =>
        `${name === "deploy" ? "Evicting" : "Deploying will evict"} the oldest evictable test stage, ${stage.slug} (${oneLine(stage.owner)}), to stay within ${testStageLimit}.`,
    ),
    warning:
      kept === undefined
        ? undefined
        : `${kept} ${name === "deploy" ? `Unless other stages leave the registry first, this deploy is projected to go over the limit of ${testStageLimit}.` : `A deploy is projected to go past the limit of ${testStageLimit}.`}`,
  } as const;
};
export class TestStageFailed extends Schema.TaggedError<TestStageFailed>()("TestStageFailed", {
  message: Schema.String,
}) {}
