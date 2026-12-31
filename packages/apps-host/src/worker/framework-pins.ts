import compare from "semver/functions/compare.js";
import major from "semver/functions/major.js";
import satisfies from "semver/functions/satisfies.js";
import valid from "semver/functions/valid.js";

type Manifest = Readonly<Record<string, unknown>> | undefined;

const field = (manifest: Manifest, key: string): Readonly<Record<string, unknown>> | undefined => {
  const value = manifest?.[key];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
};

const oldestServedPin = "2.0.0-next.4";

const exactVersion = (asked: string) => valid(asked.trim().replace(/^=\s*/u, ""));

const olderPin = (version: string, asked: string): string | undefined => {
  const pin = exactVersion(asked);
  return pin !== null &&
    major(pin) === major(version) &&
    compare(pin, oldestServedPin) >= 0 &&
    compare(pin, version) < 0
    ? pin
    : undefined;
};

export const servesAppsPin = (appsManifest: Manifest, asked: unknown): boolean => {
  const version = appsManifest?.version;
  return (
    typeof asked !== "string" ||
    typeof version !== "string" ||
    satisfies(version, asked) ||
    olderPin(version, asked) !== undefined
  );
};

export const builtWithNewerApps = (appsManifest: Manifest, asked: unknown): string | undefined => {
  const version = appsManifest?.version;
  const pin =
    typeof asked === "string" && typeof version === "string" ? olderPin(version, asked) : undefined;
  return pin === undefined
    ? undefined
    : `package.json names apps ${pin}, and the app was built with apps ${version}, the version this Executor runs; nothing needs to change.`;
};

export const admitsEffect = (appsManifest: Manifest, effectVersion: string): boolean => {
  const range = field(appsManifest, "peerDependencies")?.effect;
  return typeof range !== "string" || satisfies(effectVersion, range);
};
