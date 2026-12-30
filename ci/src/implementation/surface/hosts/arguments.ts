import { offlineEnvironment } from "../../../../../lab/src/contracts/offline.ts";

const {
  DO_NOT_TRACK: _tracking,
  EXECUTOR_DISABLE_ANALYTICS: _analytics,
  ...offline
} = offlineEnvironment;

export const probePort = 4999;
export const probeAppId = "00000000-0000-4000-8000-000000000000";

export const hostArguments = () => {
  const [root, directory, output] = process.argv.slice(2);
  if (root === undefined || directory === undefined || output === undefined)
    throw new Error("Usage: <host program> <repository root> <data directory> <report file>");
  const environment: Record<string, string> = { ...offline };
  for (const key of ["PATH", "HOME", "TMPDIR", "EXECUTOR_REGISTRY_URL", "EXECUTOR_NPM_REGISTRY"]) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  return { root, directory, output, environment };
};

export const servedHostArguments = () => {
  const reference = process.argv[5];
  if (reference === undefined)
    throw new Error(
      "Usage: <host program> <repository root> <data directory> <report file> <framework reference>",
    );
  return { ...hostArguments(), reference };
};
