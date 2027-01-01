import type { BehaviorId } from "../generated/behaviors.ts";
import type { LeftOutItem } from "./left-out.ts";
import type { FeatureId, Surface } from "./feature.ts";

export type { BehaviorId } from "../generated/behaviors.ts";

export const journeySurfaces = [
  "local-web",
  "cloud-web",
  "self-host-web",
  "cli",
  "mcp",
  "local-api",
  "cloud-api",
  "self-host-api",
  "desktop",
] as const;
export type JourneySurface = (typeof journeySurfaces)[number];

export const webSurfaces = ["local-web", "cloud-web", "self-host-web"] as const;
export type WebSurface = (typeof webSurfaces)[number];
export const isWebSurface = (surface: JourneySurface): surface is WebSurface =>
  (webSurfaces as ReadonlyArray<string>).includes(surface);

export const apiSurfaces = ["local-api", "cloud-api", "self-host-api"] as const;
export type ApiSurface = (typeof apiSurfaces)[number];
export const isApiSurface = (surface: JourneySurface): surface is ApiSurface =>
  (apiSurfaces as ReadonlyArray<string>).includes(surface);
export const apiInstance = {
  "local-api": "local",
  "cloud-api": "cloud",
  "self-host-api": "self-host",
} as const;
export const apiPage = {
  "local-api": "local-web",
  "cloud-api": "cloud-web",
  "self-host-api": "self-host-web",
} as const;

export type JourneyCheckpoint = {
  readonly id: string;
  readonly behavior: BehaviorId;
  readonly caption: string;
  readonly unordered?: { readonly items: string; readonly because: string };
  readonly surface?: "local-web";
};

export type JourneyInstance = "local" | "service" | "self-host" | "cloud" | "desktop" | "none";
export type HostedInstance = "self-host" | "cloud";
export const hostedInstances = ["self-host", "cloud"] as const;

export const hostedSurface = { "self-host": "self-host-web", cloud: "cloud-web" } as const;

export const approvalSurfaces = ["self-host-web", "cloud-web", "local-web"] as const;
export type ApprovalSurface = (typeof approvalSurfaces)[number];

export const agentApprovalModes = ["browser", "native"] as const;
export type AgentApprovalMode = (typeof agentApprovalModes)[number];

export const personSurfaces = ["local-web"] as const;
export type PersonSurface = (typeof personSurfaces)[number];

export const providerStandIns = ["github", "mcp"] as const;
export type ProviderStandIn = (typeof providerStandIns)[number];

export const providerTokenRules = ["issued-only"] as const;
export type ProviderTokenRule = (typeof providerTokenRules)[number];

export const olderReleases = ["beta-85", "beta-100", "beta-120"] as const;
export type OlderRelease = (typeof olderReleases)[number];

export type ExecuteLimits = {
  readonly timeoutMs: number;
  readonly maxToolCalls: number;
};

export type Journey = {
  readonly id: string;
  readonly feature: FeatureId;
  readonly surface: JourneySurface;
  readonly title: string;
  readonly instance: JourneyInstance;
  readonly proves: readonly [BehaviorId, ...Array<BehaviorId>];
  readonly checkpoints: ReadonlyArray<JourneyCheckpoint>;
  readonly browser?: WebSurface;
  readonly person?: "signed-in" | "none";
  readonly agent?: AgentApprovalMode;
  readonly personIn?: PersonSurface;
  readonly catalog?: "stand-in";
  readonly npmRegistry?: "stand-in";
  readonly limits?: ExecuteLimits;
  readonly provider?: ProviderStandIn;
  readonly leavesOut?: ReadonlyArray<LeftOutItem>;
  readonly providerTokens?: ProviderTokenRule;
  readonly client?: "oauth";
  readonly olderData?: OlderRelease;
  readonly signsInTo?: HostedInstance;
};

export type Blocked = {
  readonly behavior: BehaviorId;
  readonly surface: Surface;
  readonly seam: string;
};

export type JourneyProblem = {
  readonly journey: string | undefined;
  readonly message: string;
};

export const journeyIdPattern = /^[a-z0-9][a-z0-9-]{0,40}\.[a-z0-9][a-z0-9-]{0,20}$/u;
export const checkpointIdPattern = /^[a-z0-9][a-z0-9-]{0,20}$/u;
