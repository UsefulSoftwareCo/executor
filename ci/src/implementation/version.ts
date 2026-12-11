import { Option, Schema } from "effect";
import { compareReleaseVersions, ReleaseVersion } from "@executor-js/utils/release-version";

export const releaseTagPrefix = "executor@";

const decode = (value: string) =>
  Schema.decodeUnknownOption(ReleaseVersion)(value).pipe(Option.getOrUndefined);

export const releasedVersions = (names: ReadonlyArray<string>) =>
  names
    .map((name) => (name.startsWith(releaseTagPrefix) ? name.slice(releaseTagPrefix.length) : name))
    .map(decode)
    .filter((version): version is string => version !== undefined);

const betaVersion = /^(\d+\.\d+\.\d+)-beta\.(\d+)$/u;

export const nextBeta = (released: ReadonlyArray<string>): string | undefined => {
  const newest = releasedVersions(released)
    .filter((version) => betaVersion.test(version))
    .toSorted(compareReleaseVersions)
    .at(-1);
  const beta = newest === undefined ? null : betaVersion.exec(newest);
  return beta === null ? undefined : `${beta[1]}-beta.${Number(beta[2]) + 1}`;
};
