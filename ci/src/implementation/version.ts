import { Option, Schema } from "effect";
import { compareReleaseVersions, ReleaseVersion } from "@executor-js/utils/release-version";
import { neverReleased } from "../contracts/release-channels.ts";

export const releaseTagPrefix = "executor@";

const decode = (value: string) =>
  Schema.decodeUnknownOption(ReleaseVersion)(value).pipe(Option.getOrUndefined);

export const releasedVersions = (names: ReadonlyArray<string>) =>
  names
    .map((name) => (name.startsWith(releaseTagPrefix) ? name.slice(releaseTagPrefix.length) : name))
    .map(decode)
    .filter((version): version is string => version !== undefined);

const betaVersion = /^(\d+\.\d+\.\d+)-beta\.(\d+)$/u;
const stableVersion = /^(\d+)\.(\d+)\.\d+$/u;

export const nextBeta = (released: ReadonlyArray<string>): string | undefined => {
  const newest = releasedVersions(released)
    .filter((version) => !neverReleased.includes(version))
    .toSorted(compareReleaseVersions)
    .at(-1);
  if (newest === undefined) return undefined;
  const beta = betaVersion.exec(newest);
  if (beta !== null) return `${beta[1]}-beta.${Number(beta[2]) + 1}`;
  const stable = stableVersion.exec(newest);
  return stable === null ? undefined : `${stable[1]}.${Number(stable[2]) + 1}.0-beta.1`;
};
