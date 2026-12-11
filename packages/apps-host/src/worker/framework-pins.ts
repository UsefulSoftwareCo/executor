import satisfies from "semver/functions/satisfies.js";

type Manifest = Readonly<Record<string, unknown>> | undefined;

const field = (manifest: Manifest, key: string): Readonly<Record<string, unknown>> | undefined => {
  const value = manifest?.[key];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
};

export const servesAppsPin = (appsManifest: Manifest, asked: unknown): boolean => {
  const version = appsManifest?.version;
  return typeof asked !== "string" || typeof version !== "string" || satisfies(version, asked);
};

export const admitsEffect = (appsManifest: Manifest, effectVersion: string): boolean => {
  const range = field(appsManifest, "peerDependencies")?.effect;
  return typeof range !== "string" || satisfies(effectVersion, range);
};
