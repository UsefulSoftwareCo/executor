export const releaseDockerfiles = [
  "apps/hosted/self-host/Dockerfile",
  "packages/browser/Dockerfile",
  "ci/docker/collector.Dockerfile",
] as const;

export const releaseImageWorkflows = [".github/workflows/release-pipeline.yml"] as const;

const digest = /@sha256:[0-9a-f]{64}$/u;

export interface ImageReference {
  readonly where: string;
  readonly reference: string;
}

export const dockerfileReferences = (path: string, text: string): ReadonlyArray<ImageReference> => {
  const stages = new Set<string>();
  const references: Array<ImageReference> = [];
  text
    .replace(/\\\n/gu, " ")
    .split("\n")
    .forEach((line, index) => {
      const where = `${path}:${index + 1}`;
      const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/iu.exec(line);
      if (from !== null) {
        const image = from[1] ?? "";
        if (image !== "scratch" && !stages.has(image) && !image.includes("${"))
          references.push({ where, reference: image });
        if (from[2] !== undefined) stages.add(from[2]);
        return;
      }
      for (const copied of line.matchAll(/--from=(\S+)/giu)) {
        const image = copied[1] ?? "";
        if (!stages.has(image) && /[:/@]/u.test(image))
          references.push({ where, reference: image });
      }
    });
  return references;
};

export const workflowImageReferences = (
  path: string,
  text: string,
): ReadonlyArray<ImageReference> =>
  text.split("\n").flatMap((line, index) => {
    const image = /driver-opts:\s*image=(\S+)/u.exec(line)?.[1];
    return image === undefined ? [] : [{ where: `${path}:${index + 1}`, reference: image }];
  });

export const imageReferenceProblems = (
  references: ReadonlyArray<ImageReference>,
): ReadonlyArray<string> =>
  references
    .filter((entry) => !digest.test(entry.reference))
    .map(
      (entry) =>
        `${entry.where} names ${entry.reference} without a digest. The release runs every Docker job on an empty store of its own, which keeps other jobs' images out; a digest is the second line, so a tag moved on the registry cannot change what the release builds from. Name it as image:tag@sha256:<index digest>.`,
    );
