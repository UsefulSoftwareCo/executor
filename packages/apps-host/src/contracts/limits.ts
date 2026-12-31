const MiB = 1024 * 1024;

export interface FileLimits {
  readonly writeBytes: number;
  readonly appBytes: number;
}

export const defaultFileLimits: FileLimits = {
  writeBytes: 100 * MiB,
  appBytes: 5 * 1024 * MiB,
};

export const refusedEventsBodyBytes = 64 * 1024;

export interface HostLimits {
  readonly wakesPerHour: number;
  readonly wakeSpacingMs: number;
  readonly startsAtOnce: number;
  readonly firstResponseMs: number;
  readonly firstResponseCeilingMs: number;
  readonly databaseBytes: number;
  readonly recordsBytes: number;
}

export const defaultHostLimits: HostLimits = {
  wakesPerHour: 600,
  wakeSpacingMs: 60_000,
  startsAtOnce: 8,
  firstResponseMs: 60_000,
  firstResponseCeilingMs: 10 * 60_000,
  databaseBytes: 8 * 1024 ** 3,
  recordsBytes: 500 * MiB,
};

export interface MemberListLimits {
  readonly toolsPerList: number;
  readonly bytesPerList: number;
  readonly listsPerDeployment: number;
  readonly bytesPerDeployment: number;
  readonly membersPerDeployment: number;
}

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

export const appFileCacheSeconds = 30 * 24 * 60 * 60;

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

export const accountCallLimits = {
  atOnce: 8,
  waitMs: 30_000,
  retryAfterMs: 5_000,
  holdMs: 10_000,
  reason:
    "How many of one app's account calls (tokens, lists, owners, rejections) the app host sends to the host at once; the rest wait their turn in the app's own object, and one that waits longer than waitMs is told to try again. Each holds a database connection while it runs, and every app shares one small pool, so without this a single app asking for several hundred tokens at once leaves none for anyone else. A call still running after holdMs, such as a renewal waiting on a slow provider, gives up its place but not its answer.",
} as const;

export const accountHookLimits = {
  hookMs: 30_000,
  resultReserveMs: 2_000,
  shortestHookMs: 1_000,
  reason:
    "An account hook runs for at most hookMs. An unlink's claim lasts hookMs from its first start, after which the event store unlinks the account anyway, so the app host gives the hook only what is left of the claim less resultReserveMs to record its result, and runs no hook with less than shortestHookMs.",
} as const;

export const skillCatalogLimits = {
  ms: 10_000,
  filesUntilMs: 9_500,
  skillsAtOnce: 8,
  reason:
    "How long the skills an app serves from its own MCP server may take to read. Files still unread after filesUntilMs are given up, so the skills read by then are served instead of none. Up to skillsAtOnce skills are read at once, each file by file, so a request sends an app at most that many reads at a time and a slow skill holds one place.",
} as const;
