import type {
  BehaviorId,
  Journey,
  JourneyCheckpoint,
  ProviderStandIn,
} from "../contracts/journey.ts";
import type { FeatureId } from "../contracts/feature.ts";

export type HostedProduct = "self-host" | "cloud";
export const productName = { "self-host": "self-host", cloud: "Cloud" } as const;
export const webSurface = { "self-host": "self-host-web", cloud: "cloud-web" } as const;

export const onBoth = <
  const F extends FeatureId,
  const P extends readonly [BehaviorId, ...BehaviorId[]],
  const X extends { readonly provider?: ProviderStandIn } = {},
>(spec: {
  readonly prefix: string;
  readonly name: string;
  readonly feature: F;
  readonly title: (product: string) => string;
  readonly proves: P;
  readonly checkpoints: ReadonlyArray<JourneyCheckpoint>;
  readonly selfHostBuildsApps?: true;
  readonly extra?: X;
}) => {
  const make = <I extends HostedProduct>(instance: I) =>
    ({
      id: `${spec.prefix}.${spec.name}-${instance}`,
      feature: spec.feature,
      surface: webSurface[instance],
      title: spec.title(productName[instance]),
      instance,
      person: "signed-in",
      proves: spec.proves,
      checkpoints: spec.checkpoints,
      ...(instance === "self-host" && spec.selfHostBuildsApps === true
        ? { npmRegistry: "stand-in" as const }
        : {}),
      ...(spec.extra as X),
    }) as const satisfies Journey;
  return { selfHost: make("self-host"), cloud: make("cloud") } as const;
};
