import { Schema } from "effect";
import { SemVer } from "../contracts/lexicons.ts";

interface Parsed {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: ReadonlyArray<string>;
}

export const parseVersion = (version: string): Parsed | undefined => {
  if (!Schema.is(SemVer)(version)) return undefined;
  const [core = "", ...rest] = version.split("-");
  const [major = 0, minor = 0, patch = 0] = core.split(".").map(Number);
  const pre = rest.join("-");
  return { major, minor, patch, prerelease: pre === "" ? [] : pre.split(".") };
};

const compareIdentifier = (left: string, right: string) => {
  const leftNumeric = /^\d+$/u.test(left);
  const rightNumeric = /^\d+$/u.test(right);
  if (leftNumeric && rightNumeric) return Number(left) - Number(right);
  if (leftNumeric) return -1;
  if (rightNumeric) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
};

/** https://semver.org/#spec-item-11 */
export const compareVersions = (left: Parsed, right: Parsed): number => {
  const core = left.major - right.major || left.minor - right.minor || left.patch - right.patch;
  if (core !== 0) return core;
  if (left.prerelease.length === 0 || right.prerelease.length === 0)
    return right.prerelease.length - left.prerelease.length;
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index++) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const difference = compareIdentifier(a, b);
    if (difference !== 0) return difference;
  }
  return 0;
};

export type VersionRequest =
  | { readonly kind: "exact"; readonly version: string }
  | { readonly kind: "range"; readonly matches: (version: Parsed) => boolean };

export const parseRequest = (request: string | undefined): VersionRequest | undefined => {
  const text = (request ?? "").trim();
  if (text === "" || text === "*" || text === "latest")
    return { kind: "range", matches: (version) => version.prerelease.length === 0 };
  if (parseVersion(text) !== undefined) return { kind: "exact", version: text };
  const operator = /^(\^|~|>=)/u.exec(text)?.[1];
  const base = operator === undefined ? undefined : parseVersion(text.slice(operator.length));
  if (operator === undefined || base === undefined) return undefined;
  const stable = (version: Parsed) =>
    version.prerelease.length === 0 && compareVersions(version, base) >= 0;
  switch (operator) {
    case "^":
      return {
        kind: "range",
        matches: (version) =>
          stable(version) &&
          (base.major > 0
            ? version.major === base.major
            : base.minor > 0
              ? version.major === 0 && version.minor === base.minor
              : version.major === 0 && version.minor === 0 && version.patch === base.patch),
      };
    case "~":
      return {
        kind: "range",
        matches: (version) =>
          stable(version) && version.major === base.major && version.minor === base.minor,
      };
    default:
      return { kind: "range", matches: stable };
  }
};
