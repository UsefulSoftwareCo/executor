import type { BehaviorId } from "@executor-js/journeys";
import type { CheckId } from "../generated/checks.ts";
import type { EndpointId } from "../generated/endpoints.ts";
import type { InvariantId } from "../invariants.ts";

export type { BehaviorId } from "@executor-js/journeys";
export type { CheckId } from "../generated/checks.ts";
export type { EndpointId } from "../generated/endpoints.ts";
export type { InvariantId } from "../invariants.ts";

export const testSurfaces = ["local-api", "cloud-api", "self-host-api", "mcp", "cli"] as const;
export type TestSurface = (typeof testSurfaces)[number];

export type Verified = BehaviorId | EndpointId;

export type KnownDefect = {
  readonly defect: string;
  readonly smallest: string;
};

export type KnownDefects = Readonly<Record<string, KnownDefect>>;

export type SurfaceTest = {
  readonly title: string;
  readonly verifies: readonly [Verified, ...Array<Verified>];
  readonly knownDefects?: KnownDefects;
};

export type InvariantTest = {
  readonly title: string;
  readonly invariant: InvariantId;
  readonly knownDefects?: KnownDefects;
};

export type SurfaceTestFile = {
  readonly id: string;
  readonly kind: "surface";
  readonly surfaces: readonly [TestSurface, ...Array<TestSurface>];
  readonly tests: Readonly<Record<string, SurfaceTest>>;
};

export type InvariantTestFile = {
  readonly id: string;
  readonly kind: "invariant";
  readonly tests: Readonly<Record<string, InvariantTest>>;
};

export type CheckTest = {
  readonly title: string;
  readonly check: CheckId;
};

export type CheckTestFile = {
  readonly id: string;
  readonly kind: "check";
  readonly tests: Readonly<Record<string, CheckTest>>;
};

export type TestFile = SurfaceTestFile | InvariantTestFile | CheckTestFile;

export type UnprovenCheck = {
  readonly why: string;
};

export type Invariant = {
  readonly file: string;
  readonly rule: string;
  readonly whyNoSurface: string;
  readonly imports: readonly [string, ...Array<string>];
};

export const breakFailures = ["assertion", "snapshot"] as const;
export type BreakFailure = (typeof breakFailures)[number];

export type BreakNote = {
  readonly fails: BreakFailure;
  readonly why: string;
};

export type PolicyProblem = {
  readonly where: string;
  readonly message: string;
};

export const testFileIdPattern = /^[a-z0-9][a-z0-9-]{0,40}$/u;
export const testKeyPattern = /^[a-z0-9][a-z0-9-]{0,48}$/u;
export const knownDefectPattern = /^[a-z0-9][a-z0-9-]{0,80}$/u;
export const testId = (file: string, key: string) => `${file}.${key}`;
