import { Effect, Option } from "effect";
import type { VendorStoreShape } from "./r2.ts";

export interface AssetsLike {
  fetch(
    input: string,
    init?: { readonly method: "HEAD" },
  ): Promise<{ readonly ok: boolean; text(): Promise<string> }>;
}

export class DeployedVendorSetsAreFixed extends Error {
  override readonly name = "DeployedVendorSetsAreFixed";
}

const safeKey = /^[0-9a-f]{64}$/u;

const assetPath = (key: string) => `https://assets.invalid/vendor/${key}.json`;

export const assetsVendorStore = (assets: AssetsLike): VendorStoreShape => {
  const fixed = (what: string) =>
    Effect.fail(
      new DeployedVendorSetsAreFixed(
        `The platform's vendor sets are ${what} only by a deploy, never by an app host.`,
      ),
    );
  const read = (key: string) =>
    safeKey.test(key)
      ? Effect.tryPromise(async () => {
          const response = await assets.fetch(assetPath(key));
          return response.ok ? Option.some(await response.text()) : Option.none<string>();
        })
      : Effect.succeed(Option.none<string>());
  return {
    put: () => fixed("written"),
    get: read,
    has: (key) =>
      safeKey.test(key)
        ? Effect.tryPromise(async () => (await assets.fetch(assetPath(key), { method: "HEAD" })).ok)
        : Effect.succeed(false),
    list: Effect.succeed([]),
    remove: () => fixed("removed"),
    nameOf: (key) => `${key}.json`,
  };
};

export interface SupportedVendorSet {
  readonly apps: string;
  readonly effect: string;
  readonly key: string;
  readonly subpaths?: ReadonlyArray<string> | undefined;
  readonly versions?: Readonly<Record<string, string>> | undefined;
  readonly entries?: ReadonlyArray<string> | undefined;
}

export const supportedVendorSets = async (
  assets: AssetsLike,
): Promise<ReadonlyArray<SupportedVendorSet>> => {
  const response = await assets.fetch("https://assets.invalid/vendor/supported.json");
  if (!response.ok) return [];
  return JSON.parse(await response.text()) as ReadonlyArray<SupportedVendorSet>;
};
