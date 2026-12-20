import type { FeatureId } from "../contracts/feature.ts";
import type { BehaviorId, Journey, JourneyCheckpoint } from "../contracts/journey.ts";
import type { LeftOutItem } from "../contracts/left-out.ts";

type ApiHost = "local" | "cloud" | "self-host";
export const apiHostName = { local: "Local", cloud: "Cloud", "self-host": "self-host" } as const;

interface Spec<P extends readonly [BehaviorId, ...BehaviorId[]]> {
  readonly prefix: `api-${string}`;
  readonly name: string;
  readonly feature: FeatureId;
  readonly hosts: ReadonlyArray<ApiHost>;
  readonly title: (host: string) => string;
  readonly proves: P;
  readonly selfHostBuildsApps?: true;
  readonly leavesOut?: ReadonlyArray<LeftOutItem>;
}

const chosen = <J extends Journey>(
  hosts: ReadonlyArray<ApiHost>,
  all: { readonly local: J; readonly cloud: J; readonly selfHost: J },
) =>
  hosts.map((host) => (host === "local" ? all.local : host === "cloud" ? all.cloud : all.selfHost));

export const onHosts = <const P extends readonly [BehaviorId, ...BehaviorId[]]>(spec: Spec<P>) => {
  const id = (host: ApiHost) => `${spec.prefix}.${spec.name}-${host}`;
  const local = {
    id: id("local"),
    feature: spec.feature,
    surface: "local-api",
    title: spec.title(apiHostName.local),
    instance: "local",
    proves: spec.proves,
    checkpoints: [],
  } as const satisfies Journey;
  const cloud = {
    id: id("cloud"),
    feature: spec.feature,
    surface: "cloud-api",
    title: spec.title(apiHostName.cloud),
    instance: "cloud",
    person: "signed-in",
    ...(spec.leavesOut === undefined ? {} : { leavesOut: spec.leavesOut }),
    proves: spec.proves,
    checkpoints: [],
  } as const satisfies Journey;
  const selfHost = {
    id: id("self-host"),
    feature: spec.feature,
    surface: "self-host-api",
    title: spec.title(apiHostName["self-host"]),
    instance: "self-host",
    person: "signed-in",
    ...(spec.selfHostBuildsApps === true ? { npmRegistry: "stand-in" as const } : {}),
    ...(spec.leavesOut === undefined ? {} : { leavesOut: spec.leavesOut }),
    proves: spec.proves,
    checkpoints: [],
  } as const satisfies Journey;
  return {
    local,
    cloud,
    selfHost,
    declared: chosen<Journey>(spec.hosts, { local, cloud, selfHost }),
  } as const;
};

export const onHostsWithPage = <
  const P extends readonly [BehaviorId, ...BehaviorId[]],
  const C extends readonly [JourneyCheckpoint, ...JourneyCheckpoint[]],
>(
  spec: Spec<P> & { readonly checkpoints: C },
) => {
  const id = (host: ApiHost) => `${spec.prefix}.${spec.name}-${host}`;
  const local = {
    id: id("local"),
    feature: spec.feature,
    surface: "local-api",
    title: spec.title(apiHostName.local),
    instance: "local",
    browser: "local-web",
    proves: spec.proves,
    checkpoints: spec.checkpoints,
  } as const satisfies Journey;
  const cloud = {
    id: id("cloud"),
    feature: spec.feature,
    surface: "cloud-api",
    title: spec.title(apiHostName.cloud),
    instance: "cloud",
    person: "signed-in",
    ...(spec.leavesOut === undefined ? {} : { leavesOut: spec.leavesOut }),
    browser: "cloud-web",
    proves: spec.proves,
    checkpoints: spec.checkpoints,
  } as const satisfies Journey;
  const selfHost = {
    id: id("self-host"),
    feature: spec.feature,
    surface: "self-host-api",
    title: spec.title(apiHostName["self-host"]),
    instance: "self-host",
    person: "signed-in",
    ...(spec.selfHostBuildsApps === true ? { npmRegistry: "stand-in" as const } : {}),
    ...(spec.leavesOut === undefined ? {} : { leavesOut: spec.leavesOut }),
    browser: "self-host-web",
    proves: spec.proves,
    checkpoints: spec.checkpoints,
  } as const satisfies Journey;
  return {
    local,
    cloud,
    selfHost,
    declared: chosen<Journey>(spec.hosts, { local, cloud, selfHost }),
  } as const;
};
