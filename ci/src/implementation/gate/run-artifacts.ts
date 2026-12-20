export type RunArtifact = {
  readonly id: number;
  readonly name: string;
  readonly created_at: string;
  readonly expired: boolean;
};

const globOf = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, ".*")}$`, "u");

export const artifactsToDownload = (
  artifacts: ReadonlyArray<RunArtifact>,
  wanted: { readonly patterns: ReadonlyArray<string>; readonly excluded: ReadonlyArray<string> },
): ReadonlyArray<RunArtifact> => {
  const take = wanted.patterns.map(globOf);
  const skip = wanted.excluded.map(globOf);
  const newest = new Map<string, RunArtifact>();
  for (const artifact of artifacts) {
    if (artifact.expired) continue;
    if (!take.some((pattern) => pattern.test(artifact.name))) continue;
    if (skip.some((pattern) => pattern.test(artifact.name))) continue;
    const known = newest.get(artifact.name);
    if (
      known === undefined ||
      Date.parse(artifact.created_at) > Date.parse(known.created_at) ||
      (artifact.created_at === known.created_at && artifact.id > known.id)
    )
      newest.set(artifact.name, artifact);
  }
  return [...newest.values()].toSorted((left, right) => left.name.localeCompare(right.name));
};

export const transientStatus = (status: number) => status === 429 || status >= 500;

export const missingArtifactsFile = "missing-artifacts.txt";

export const stillToFetch = (
  chosen: ReadonlyArray<RunArtifact>,
  downloaded: (name: string) => string | undefined,
): ReadonlyArray<RunArtifact> =>
  chosen.filter((artifact) => downloaded(artifact.name) !== String(artifact.id));
