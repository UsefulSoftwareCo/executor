import { Schema } from "effect";
import { ReleaseVersion } from "@executor-js/utils/release-version";
import { CommitSha } from "./products.ts";
import type { Channel } from "./release-channels.ts";
import type { CandidateCadence } from "./release-rules.ts";

export const candidateCadence: CandidateCadence = "when-due";

export const releaseEnvironments = {
  signing: {
    name: "signing",
    branches: ["main"],
    secrets: [
      "EXECUTOR_MAC_SIGNING_KEY",
      "EXECUTOR_MAC_SIGNING_CERTIFICATE",
      "EXECUTOR_MAC_NOTARY_KEY",
      "EXECUTOR_MAC_NOTARY_KEY_ID",
      "EXECUTOR_MAC_NOTARY_ISSUER",
    ],
  },
  publish: {
    name: "publish",
    branches: ["main"],
    secrets: ["NPM_TOKEN", "PUBLIC_RELEASE_APP_CLIENT_ID", "PUBLIC_RELEASE_APP_PRIVATE_KEY"],
  },
} as const;

export const retiredReleaseEnvironment = "release";

export const publishReviewersSetting = "PUBLISH_ENVIRONMENT_REVIEWERS";

export const DestinationName = Schema.Literals(["public", "rehearsal"]);
export type DestinationName = typeof DestinationName.Type;

export interface Destination {
  readonly name: DestinationName;
  readonly releaseRepository: string;
  readonly releaseTag: (version: string) => string;
  readonly releaseTagPattern: string;
  readonly versionFloor: string | undefined;
  readonly assetBase: (version: string) => string;
  readonly feedRepository: string;
  readonly feedTag: string;
  readonly feedUrl: string;
  readonly npmRegistry: string;
  readonly npmPublishes: boolean;
  readonly tapRepository: string;
  readonly tapBranch: string;
  readonly image: string;
  readonly exportRepository: string;
  readonly exportBranches: Readonly<Record<Channel, string>>;
  readonly appsRecords: string;
  readonly history: "continues" | "may-start-empty";
  readonly docs:
    | { readonly kind: "probe"; readonly url: string }
    | { readonly kind: "none"; readonly why: string };
}

export const rehearsalMirror = "http://127.0.0.1:47123";

export const destinations: Readonly<Record<DestinationName, Destination>> = {
  public: {
    name: "public",
    releaseRepository: "UsefulSoftwareCo/executor",
    releaseTag: (version) => `executor@${version}`,
    releaseTagPattern: "executor@*",
    versionFloor: undefined,
    assetBase: (version) =>
      `https://github.com/UsefulSoftwareCo/executor/releases/download/${encodeURIComponent(`executor@${version}`)}`,
    feedRepository: "UsefulSoftwareCo/executor",
    feedTag: "executor-v2-desktop-updates",
    feedUrl:
      "https://github.com/UsefulSoftwareCo/executor/releases/download/executor-v2-desktop-updates",
    npmRegistry: "https://registry.npmjs.org",
    npmPublishes: true,
    tapRepository: "UsefulSoftwareCo/homebrew-tap",
    tapBranch: "main",
    image: "ghcr.io/usefulsoftwareco/executor-selfhost",
    exportRepository: "UsefulSoftwareCo/executor",
    exportBranches: {
      beta: "v2-releases",
      next: "v2-releases",
      latest: "v2-stable-releases",
    },
    appsRecords: "releases/apps/",
    history: "continues",
    docs: { kind: "probe", url: "https://executor.sh/docs/run/self-host.md" },
  },
  rehearsal: {
    name: "rehearsal",
    releaseRepository: "UsefulSoftwareCo/executor-next",
    releaseTag: (version) => `rehearsal-${version}`,
    releaseTagPattern: "rehearsal-*",
    versionFloor: "2.0.0-beta.1000",
    assetBase: (version) => `${rehearsalMirror}/download/rehearsal-${version}`,
    feedRepository: "UsefulSoftwareCo/executor-next",
    feedTag: "rehearsal-desktop-updates",
    feedUrl: `${rehearsalMirror}/download/rehearsal-desktop-updates`,
    npmRegistry: "http://127.0.0.1:4873",
    npmPublishes: false,
    tapRepository: "UsefulSoftwareCo/executor-next",
    tapBranch: "rehearsal-homebrew-tap",
    image: "ghcr.io/usefulsoftwareco/executor-next-rehearsal",
    exportRepository: "UsefulSoftwareCo/executor-next",
    exportBranches: {
      beta: "rehearsal-v2-releases",
      next: "rehearsal-v2-releases",
      latest: "rehearsal-v2-stable-releases",
    },
    appsRecords: "rehearsals/apps/",
    history: "may-start-empty",
    docs: {
      kind: "none",
      why: "A rehearsal has no docs site of its own: the public docs follow only public releases.",
    },
  },
};

export const ReleasePath = Schema.Literals(["promotion", "inline", "restamped"]);
export type ReleasePath = typeof ReleasePath.Type;

export const Phase = Schema.Struct({
  name: Schema.String,
  startedAt: Schema.String,
  seconds: Schema.Number,
  job: Schema.optional(Schema.String),
  detail: Schema.optional(Schema.String),
});
export type Phase = typeof Phase.Type;

export const Surface = Schema.Struct({
  name: Schema.String,
  servingAt: Schema.String,
  minutesAfterTrigger: Schema.Number,
  evidence: Schema.String,
});
export type Surface = typeof Surface.Type;

export const Candidate = Schema.Struct({
  format: Schema.Literal(1),
  destination: DestinationName,
  commit: CommitSha,
  version: ReleaseVersion,
  manifest: Schema.String,
  builtAt: Schema.String,
  run: Schema.String,
  seconds: Schema.Number,
  phases: Schema.Array(Phase),
});
export type Candidate = typeof Candidate.Type;

export const docsSurface = "install commands in the docs";

export const Unmeasured = Schema.Struct({ surface: Schema.String, why: Schema.String });
export type Unmeasured = typeof Unmeasured.Type;

export const PublicationLock = Schema.Struct({
  format: Schema.Literal(1),
  run: Schema.String,
  url: Schema.String,
  commit: Schema.String,
  version: Schema.String,
  startedAt: Schema.String,
});
export type PublicationLock = typeof PublicationLock.Type;

export const ReleaseRecord = Schema.Struct({
  format: Schema.Literal(1),
  requirement: Schema.Literal("release-duration"),
  destination: DestinationName,
  commit: CommitSha,
  version: ReleaseVersion,
  path: ReleasePath,
  rehearsalCase: Schema.optional(Schema.String),
  triggeredAt: Schema.String,
  lastSurfaceAt: Schema.optional(Schema.String),
  minutes: Schema.optional(Schema.Number),
  outcome: Schema.Literals(["published", "failed", "interrupted"]),
  phases: Schema.Array(Phase),
  surfaces: Schema.Array(Surface),
  unmeasured: Schema.optional(Schema.Array(Unmeasured)),
  retries: Schema.Array(Schema.String),
  notarization: Schema.Array(
    Schema.Struct({
      product: Schema.String,
      label: Schema.String,
      seconds: Schema.Number,
      resumed: Schema.Boolean,
    }),
  ),
  run: Schema.String,
  apps: Schema.optional(
    Schema.Struct({
      version: Schema.String,
      mergedAt: Schema.String,
      servedAt: Schema.optional(Schema.String),
      minutesFromMerge: Schema.optional(Schema.Number),
    }),
  ),
});
export type ReleaseRecord = typeof ReleaseRecord.Type;
