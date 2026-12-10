import { Schema } from "effect";

const MiB = 1024 * 1024;

export interface FileLimits {
  readonly writeBytes: number;
  readonly appBytes: number;
}

export const defaultFileLimits: FileLimits = {
  writeBytes: 100 * MiB,
  appBytes: 5 * 1024 * MiB,
};

export interface HostLimits {
  readonly wakesPerHour: number;
  readonly wakeSpacingMs: number;
  readonly loadedApps: number;
  readonly startsAtOnce: number;
  readonly firstResponseMs: number;
  readonly firstResponseCeilingMs: number;
  readonly databaseBytes: number;
  readonly recordsBytes: number;
  readonly idleGapMs: number;
  readonly idleHoldMs: number;
}

export const defaultHostLimits: HostLimits = {
  wakesPerHour: 600,
  wakeSpacingMs: 60_000,
  loadedApps: 200,
  startsAtOnce: 8,
  firstResponseMs: 60_000,
  firstResponseCeilingMs: 10 * 60_000,
  databaseBytes: 8 * 1024 ** 3,
  recordsBytes: 500 * MiB,
  idleGapMs: 5 * 60_000,
  idleHoldMs: 5 * 60_000,
};

export const cloudHostLimits: HostLimits = {
  ...defaultHostLimits,
  idleGapMs: 2_000,
  idleHoldMs: 30_000,
};

export interface MemberListLimits {
  readonly toolsPerList: number;
  readonly bytesPerList: number;
  readonly listsPerDeployment: number;
  readonly bytesPerDeployment: number;
  readonly membersPerDeployment: number;
}

export const MemberListLimitsJson = Schema.fromJsonString(
  Schema.Struct({
    toolsPerList: Schema.Int,
    bytesPerList: Schema.Int,
    listsPerDeployment: Schema.Int,
    bytesPerDeployment: Schema.Int,
    membersPerDeployment: Schema.Int,
  }),
);

export const defaultMemberListLimits: MemberListLimits = {
  toolsPerList: 10_000,
  bytesPerList: 8 * MiB,
  listsPerDeployment: 512,
  bytesPerDeployment: 256 * MiB,
  membersPerDeployment: 10_000,
};

export interface CallLimits {
  readonly cpuMs: number;
}

export const defaultCallLimits: CallLimits = {
  cpuMs: 30_000,
};

export const subrequestBudgetReason = "SubrequestBudget";

export interface CopySubrequestLimits {
  readonly letGoQuietAt: number;
  readonly letGoAt: number;
  readonly probeEveryMs: number;
}

export const copySubrequests = {
  platformLimit: 10_000,
  limits: {
    letGoQuietAt: 4_000,
    letGoAt: 7_000,
    probeEveryMs: 30_000,
  } satisfies CopySubrequestLimits,
  reason:
    "Cloudflare counts the outbound requests of an app's copy over the copy's whole life rather than per call (cloudflare/workerd#7572) and refuses every one past 10,000: each fetch, socket and WebSocket it opens, each call it starts to the app host, and each Cache API operation. Stopping the copy (aborting its facet) gives the next copy a full allowance even in the same isolate (measured on Executor Cloud, 2026-12-09). The platform charges a request before the app host sees it, and charges some the app host never sees (the Cache API, a TLS socket the host's outbound refuses), so the host's count is an estimate and its allowances keep a wide margin. At 4,000 the host replaces the copy at a moment with no call open, no hook running and no stored work in flight; at 7,000 it replaces the copy within 5 s even with calls, a hook or stored work in flight: calls and a hook still open then are cut off with a retryable stop, the hook runs again on the new copy, and stored work runs again there as after a deploy or a restart. The 3,000 left are for the requests made during those 5 s and those the host cannot count. If the platform refuses anyway, the host confirms it by challenging the copy to send it a new request, and replaces the copy once that request cannot arrive. Starts after a let-go are counted against the app's wake budget like any other wake.",
} as const;

export interface DeployLimits {
  readonly perOrganizationPerHour: number;
}

export const defaultDeployLimits: DeployLimits = {
  perOrganizationPerHour: 60,
};

export interface PublicRateLimits {
  readonly requestsPerMinute: number;
  readonly writesPerMinute: number;
  readonly trackedAddresses: number;
}

export const defaultPublicRateLimits: PublicRateLimits = {
  requestsPerMinute: 60,
  writesPerMinute: 10,
  trackedAddresses: 10_000,
};

export interface InstallLimits {
  readonly packages: number;
  readonly downloadBytes: number;
  readonly unpackedBytes: number;
  readonly entriesPerTarball: number;
  readonly metadataBytes: number;
}

export const defaultInstallLimits: InstallLimits = {
  packages: 1_000,
  downloadBytes: 256 * MiB,
  unpackedBytes: 512 * MiB,
  entriesPerTarball: 50_000,
  metadataBytes: 32 * MiB,
};

export const cloudPublicRateLimits: PublicRateLimits = {
  ...defaultPublicRateLimits,
  writesPerMinute: defaultPublicRateLimits.requestsPerMinute,
};

export const loadedCodeLimitBytes = 64 * MiB;

export const suspendedHostRecheck = {
  ms: 15 * 60_000,
  reason:
    "A suspended app host checks this often whether its organisation is named again: rarely enough that a suspended app costs next to nothing, while any call to it resumes it at once.",
} as const;

export const appLoadLimit = {
  ms: 30_000,
  reason:
    "How long a deploy waits for the app host to read a build's code and vendor set, load it and describe it. A build whose load outlives it is refused by name, and the app host's process is restarted, so the next deploy does not wait on what is stuck.",
} as const;

export const accountHookLimits = {
  hookMs: 30_000,
  resultReserveMs: 2_000,
  shortestHookMs: 1_000,
  reason:
    "An account hook runs for at most hookMs. An unlink's claim lasts hookMs from its first start, after which the event store unlinks the account anyway, so the app host gives the hook only what is left of the claim less resultReserveMs to record its result, and runs no hook with less than shortestHookMs.",
} as const;
