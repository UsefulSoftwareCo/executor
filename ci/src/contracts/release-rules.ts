import { compareReleaseVersions } from "@executor-js/utils/release-version";
import type { GithubOidcClaims } from "./proof-store.ts";
import { productStorePolicy, type Permission } from "./product-store.ts";
import {
  channelOf,
  isPreview,
  mainBranch,
  neverReleased,
  previewChannels,
  type Channel,
} from "./release-channels.ts";
import { runIdOf } from "./verdict.ts";

export const storePermissionProblems = (
  claims: GithubOidcClaims,
  wanted: Permission,
  policy: typeof productStorePolicy = productStorePolicy,
): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  if (claims.repository !== policy.repository)
    problems.push(`repository ${claims.repository} may not use the product store`);
  if (claims.repository_id !== policy.repositoryId)
    problems.push(`repository id ${claims.repository_id} may not use the product store`);
  if (claims.repository_owner_id !== policy.repositoryOwnerId)
    problems.push(
      `repository owner id ${claims.repository_owner_id} may not use the product store`,
    );
  if (wanted === "read" || problems.length > 0) return problems;
  if (claims.event_name === "pull_request" || claims.event_name === "pull_request_target")
    problems.push(`a ${claims.event_name} run may only read products`);
  if (!policy.writeRefs.some((ref) => ref === claims.ref))
    problems.push(`a run on ${claims.ref} may only read products`);
  const workflow = policy.writeWorkflows.find(
    (file) =>
      claims.job_workflow_ref ===
      `${policy.workflowPrefix}${file.slice(".github/workflows/".length)}@${claims.ref}`,
  );
  if (workflow === undefined)
    problems.push(`workflow ${claims.job_workflow_ref} may only read products`);
  return problems;
};

export type ReleasePathName = "promotion" | "restamped" | "inline";

export const releasePath = (
  missing: ReadonlyArray<{ readonly versioned: boolean }>,
): ReleasePathName =>
  missing.length === 0
    ? "promotion"
    : missing.every((product) => product.versioned)
      ? "restamped"
      : "inline";

const orderable = /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/u;

export type ChannelMove = "forward" | "same" | "back" | "unordered";

export const channelMove = (current: string | undefined, version: string): ChannelMove => {
  if (current === undefined) return "forward";
  if (!orderable.test(current) || !orderable.test(version)) return "unordered";
  const order = compareReleaseVersions(current, version);
  return order === 0 ? "same" : order > 0 ? "back" : "forward";
};

export const channelMayMove = (move: ChannelMove) => move === "forward" || move === "same";

export const channelsMoved = (
  version: string,
  previews: Readonly<Record<(typeof previewChannels)[number], ReadonlyArray<string | undefined>>>,
): ReadonlyArray<Channel> => {
  const channel = channelOf(version);
  if (channel !== "latest") return [channel];
  return [
    channel,
    ...previewChannels.filter(
      (preview) =>
        previews[preview].some((current) => current !== undefined) &&
        previews[preview].every((current) => channelMayMove(channelMove(current, version))),
    ),
  ];
};

export const publishedThings = ["public source", "release assets", "image by version"] as const;
export type PublishedThing = (typeof publishedThings)[number];

export const publishOrder = [
  { step: "preflight", makes: [], pointsAt: [] },
  { step: "export", makes: ["public source"], pointsAt: [] },
  { step: "draft", makes: [], pointsAt: [] },
  { step: "image", makes: ["image by version"], pointsAt: [] },
  { step: "release", makes: ["release assets"], pointsAt: ["public source"] },
  { step: "npm", makes: [], pointsAt: ["release assets"] },
  { step: "homebrew", makes: [], pointsAt: ["release assets"] },
  { step: "image-channel", makes: [], pointsAt: ["image by version"] },
  { step: "feed", makes: [], pointsAt: ["release assets"] },
  { step: "docs", makes: [], pointsAt: [] },
] as const satisfies ReadonlyArray<{
  readonly step: string;
  readonly makes: ReadonlyArray<PublishedThing>;
  readonly pointsAt: ReadonlyArray<PublishedThing>;
}>;

export type PublishStep = (typeof publishOrder)[number]["step"];
export const publishSteps: ReadonlyArray<PublishStep> = publishOrder.map((entry) => entry.step);

export const danglingAfter = (
  order: ReadonlyArray<{
    readonly step: string;
    readonly makes: ReadonlyArray<PublishedThing>;
    readonly pointsAt: ReadonlyArray<PublishedThing>;
  }>,
  finished: number,
): ReadonlyArray<string> => {
  const made = new Set<PublishedThing>();
  const dangling: Array<string> = [];
  for (const entry of order.slice(0, finished)) {
    for (const thing of entry.pointsAt)
      if (!made.has(thing)) dangling.push(`${entry.step} points at ${thing} before it is public`);
    for (const thing of entry.makes) made.add(thing);
  }
  return dangling;
};

export type CandidateEvent = "push" | "schedule";

export const candidateCadences = {
  "every-push": { triggers: ["push"], everyHours: 0, since: "candidate", releaseWhenReady: false },
  "when-due": {
    triggers: ["push", "schedule"],
    everyHours: 6,
    since: "release",
    releaseWhenReady: true,
  },
  "every-two-hours": {
    triggers: ["schedule"],
    everyHours: 2,
    since: "candidate",
    releaseWhenReady: false,
  },
} as const satisfies Record<
  string,
  {
    readonly triggers: ReadonlyArray<CandidateEvent>;
    readonly everyHours: number;
    readonly since: "release" | "candidate";
    readonly releaseWhenReady: boolean;
  }
>;
export type CandidateCadence = keyof typeof candidateCadences;

export const publicationResumeLimit = 3;

export interface UnfinishedPublication {
  readonly run: string;
  readonly url: string;
  readonly attempts: number;
}

export type PublicationClaim = "take" | "hold" | "refuse";

export const publicationClaim = (
  held: { readonly run: string } | undefined,
  run: string,
): PublicationClaim => (held === undefined ? "take" : held.run === run ? "hold" : "refuse");

export interface CandidateFacts {
  readonly event: CandidateEvent;
  readonly hoursSinceRelease: number | undefined;
  readonly hoursSinceCandidate: number | undefined;
  readonly headIsCandidate: boolean;
  readonly headIsReleased: boolean;
  readonly releaseRunning: boolean;
  readonly unfinishedPublication: UnfinishedPublication | undefined;
}

export interface CandidateDecision {
  readonly build: boolean;
  readonly release: boolean;
  readonly resume: string | undefined;
  readonly stalled: boolean;
  readonly why: string;
}

const idle = { build: false, release: false, resume: undefined, stalled: false } as const;

export const candidateDue = (
  cadence: CandidateCadence,
  facts: CandidateFacts,
): CandidateDecision => {
  const rule = candidateCadences[cadence];
  const triggers: ReadonlyArray<CandidateEvent> = rule.triggers;
  if (!triggers.includes(facts.event))
    return { ...idle, why: `${cadence} acts on ${triggers.join(" and ")}, not ${facts.event}` };
  if (facts.releaseRunning)
    return {
      ...idle,
      why: "a Release run is queued or running; the next check decides again after it ends",
    };
  const unfinished = facts.unfinishedPublication;
  if (unfinished !== undefined && unfinished.attempts < publicationResumeLimit)
    return {
      ...idle,
      resume: unfinished.run,
      why: `${unfinished.url} failed after it started publishing; re-run its failed jobs, which resume the same version (attempt ${unfinished.attempts + 1} of ${publicationResumeLimit})`,
    };
  if (unfinished !== undefined)
    return {
      ...idle,
      stalled: true,
      why: `${unfinished.url} failed after it started publishing, ${unfinished.attempts} times; nothing else publishes until it does. Fix the cause, then finish it with gh run rerun ${unfinished.run} --failed`,
    };
  if (facts.headIsReleased) return { ...idle, why: "main has not changed since the last release" };
  const elapsed = rule.since === "release" ? facts.hoursSinceRelease : facts.hoursSinceCandidate;
  if (elapsed !== undefined && elapsed < rule.everyHours)
    return {
      ...idle,
      why: `${elapsed.toFixed(1)} h since the last ${rule.since}, under ${rule.everyHours} h`,
    };
  return {
    ...idle,
    build: !facts.headIsCandidate,
    release: rule.releaseWhenReady,
    why: facts.headIsCandidate
      ? `main's head already has a candidate${rule.releaseWhenReady ? "; release it" : ""}`
      : `build a candidate for main's head${rule.releaseWhenReady ? ", then release it" : ""}`,
  };
};

export const verifiedPlatforms = ["linux-x64", "linux-arm64", "darwin", "win32"] as const;

export interface RunJob {
  readonly name: string;
  readonly conclusion: string | null;
}

interface PublishedBy {
  readonly version: string;
  readonly run: string;
}

export const otherVersionsOfRun = (
  records: ReadonlyArray<PublishedBy>,
  beta: PublishedBy | undefined,
): ReadonlyArray<string> => {
  const run = beta === undefined ? undefined : runIdOf(beta.run);
  return run === undefined
    ? []
    : [
        ...new Set(
          records
            .filter((record) => runIdOf(record.run) === run && record.version !== beta?.version)
            .map((record) => record.version),
        ),
      ];
};

export const unrecordedAfter = (
  beta: string | undefined,
  released: ReadonlyArray<string>,
  records: ReadonlyArray<PublishedBy>,
): ReadonlyArray<string> =>
  beta === undefined
    ? []
    : [...new Set(released)].filter(
        (version) =>
          orderable.test(version) &&
          isPreview(version) &&
          compareReleaseVersions(version, beta) > 0 &&
          !records.some((record) => record.version === version),
      );

export const failedChecks = (
  platform: string,
  results: ReadonlyArray<boolean>,
): string | undefined => {
  const failed = results.filter((passed) => !passed).length;
  if (results.length === 0) return `no check ran on ${platform}`;
  return failed === 0 ? undefined : `${failed} of ${results.length} checks failed on ${platform}`;
};

export const checksNotPassed = (
  jobs: ReadonlyArray<RunJob>,
  otherVersions: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const passed = (name: RegExp) => {
    const found = jobs.filter((job) => name.test(job.name));
    return found.length > 0 && found.every((job) => job.conclusion === "success");
  };
  return [
    ...verifiedPlatforms.filter(
      (platform) => !passed(new RegExp(`^verify / verify \\(${platform}[,)]`, "u")),
    ),
    ...(passed(/^verify \/ proof$/u) ? [] : ["proof"]),
    ...otherVersions.map(
      (version) => `its run also published ${version}, so whose checks they are is unknown`,
    ),
  ];
};

export interface ReleaseStart {
  readonly event: string;
  readonly attempt: string;
  readonly actor: string;
}

const startedByHand = (start: ReleaseStart | undefined) =>
  start !== undefined &&
  start.event === "workflow_dispatch" &&
  start.attempt === "1" &&
  start.actor !== "" &&
  !start.actor.endsWith("[bot]");

export const continuesStable = (facts: {
  readonly version: string;
  readonly claim: PublicationClaim;
  readonly attempt: string | undefined;
}) => channelOf(facts.version) !== "latest" || facts.claim !== "take" || facts.attempt === "1";

export interface StableFacts {
  readonly switchedOn: boolean;
  readonly start: ReleaseStart | undefined;
  readonly commit: string;
  readonly betaCommit: string | undefined;
  readonly betaChecksNotPassed: ReadonlyArray<string>;
  readonly newestStable: string | undefined;
  readonly holdsNewestStable: boolean;
  readonly newestBeta: string | undefined;
  readonly holdsNewestBeta: boolean;
}

export const newestOf = (kind: "preview" | "stable", released: ReadonlyArray<string>) =>
  released
    .filter(
      (version) =>
        orderable.test(version) &&
        version.startsWith("2.") &&
        isPreview(version) === (kind === "preview") &&
        !neverReleased.includes(version),
    )
    .toSorted(compareReleaseVersions)
    .at(-1);

export const previousOnChannel = (version: string, released: ReadonlyArray<string>) => {
  const before = released.filter((other) => channelMove(other, version) === "forward");
  if (isPreview(version))
    return newestOf(
      "preview",
      before.filter((other) => channelOf(other) === channelOf(version)),
    );
  const newestPreview = newestOf("preview", released);
  return newestOf("stable", before) ?? before.find((other) => other === newestPreview);
};

const stableRefusals = (
  version: string,
  fromBeta: string | undefined,
  facts: StableFacts,
): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  if (!facts.switchedOn)
    problems.push("stable releases are off (the repository variable STABLE_RELEASES is not true)");
  if (!startedByHand(facts.start))
    problems.push(
      `a stable release is started by hand, in a new Release run; this is ${facts.start === undefined ? "no Release run" : `attempt ${facts.start.attempt} of a run started by ${facts.start.actor || "nobody known"} (${facts.start.event})`}`,
    );
  if (fromBeta === undefined || !isPreview(fromBeta))
    problems.push(`a stable release names the beta it is built from, not ${fromBeta ?? "nothing"}`);
  else if (facts.betaCommit === undefined)
    problems.push(`no record says that ${fromBeta} was published`);
  else {
    if (facts.betaCommit !== facts.commit)
      problems.push(`${fromBeta} was built from ${facts.betaCommit}, not ${facts.commit}`);
    if (facts.betaChecksNotPassed.length > 0)
      problems.push(
        `${fromBeta} did not pass its checks after publishing: ${facts.betaChecksNotPassed.join(", ")}`,
      );
  }
  if (
    facts.newestStable === undefined &&
    facts.newestBeta !== undefined &&
    compareReleaseVersions(facts.newestBeta, version) > 0
  )
    problems.push(
      `the first stable release has to be above every beta, and ${facts.newestBeta} is above ${version}`,
    );
  if (facts.newestStable !== undefined && !facts.holdsNewestStable)
    problems.push(`${facts.newestStable} holds changes this commit does not`);
  if (
    facts.newestBeta !== undefined &&
    compareReleaseVersions(facts.newestBeta, version) < 0 &&
    !facts.holdsNewestBeta
  )
    problems.push(
      `${version} would be offered to people on ${facts.newestBeta}, whose changes this commit does not hold; release that beta's commit, or number the betas above ${version} first`,
    );
  return problems;
};

export interface DecisionFacts {
  readonly mode: "candidate" | "release";
  readonly version: string;
  readonly released: ReadonlyArray<string>;
  readonly commitReleasedAs: string | undefined;
  readonly workflowsAreTheCommits: boolean;
  readonly publicationHeldBy: string | undefined;
  readonly branch: string | undefined;
  readonly fromBeta: string | undefined;
  readonly stable: StableFacts | undefined;
}

export const decisionRefusals = (facts: DecisionFacts): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  if (!orderable.test(facts.version))
    problems.push(`${facts.version} is not a version a release can take`);
  else if (facts.released.includes(facts.version))
    problems.push(`${facts.version} is already public`);
  else {
    const beta = facts.version.includes("-beta.");
    const newer = facts.released.find(
      (released) =>
        orderable.test(released) &&
        released.includes("-beta.") === beta &&
        compareReleaseVersions(released, facts.version) > 0,
    );
    if (newer !== undefined)
      problems.push(`${newer} is already public, newer than ${facts.version}`);
  }
  if (facts.branch !== undefined && facts.branch !== mainBranch)
    problems.push(`a release is started from ${mainBranch}, not ${facts.branch}`);
  if (isPreview(facts.version)) {
    const newestBeta = newestOf("preview", facts.released);
    if (
      newestBeta !== undefined &&
      newestOf("stable", facts.released) === undefined &&
      facts.version.split("-")[0] !== newestBeta.split("-")[0]
    )
      problems.push(
        `until the first stable release every beta is a ${newestBeta.split("-")[0]} beta; ${facts.version} would go past it`,
      );
    if (facts.fromBeta !== undefined)
      problems.push(
        `only a stable release is built from a beta; ${facts.version} is a beta, so name the stable version too`,
      );
  } else if (facts.stable === undefined)
    problems.push(`nothing says whether this commit may become ${facts.version}`);
  else problems.push(...stableRefusals(facts.version, facts.fromBeta, facts.stable));
  if (facts.mode === "release" && facts.commitReleasedAs !== undefined)
    problems.push(`this commit is already released as ${facts.commitReleasedAs}`);
  if (facts.mode === "release" && facts.publicationHeldBy !== undefined)
    problems.push(
      `${facts.publicationHeldBy} began publishing and has not finished; it is resumed first, or reconciled and unlocked by hand (RELEASING.md)`,
    );
  if (!facts.workflowsAreTheCommits)
    problems.push(
      "the workflows running are not the ones in the commit being built; start the release from that commit's own workflows",
    );
  return problems;
};
