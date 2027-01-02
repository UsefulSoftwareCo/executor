import { randomBytes } from "node:crypto";

export const hostedTestsImages = "executor-lab-selfhost";
export const journeysImages = "executor-lab-journeys";
export type RunImageRepository = typeof hostedTestsImages | typeof journeysImages;
export const runImageLabel = "executor-lab.run-image";

export const runImageLeftAfterMs = 24 * 60 * 60_000;

const runTag = /^run-(\d{13})-[0-9a-f]{16}$/u;
const startOf = (repository: RunImageRepository, name: string) =>
  name.startsWith(`${repository}:`)
    ? runTag.exec(name.slice(repository.length + 1))?.[1]
    : undefined;

// external: the name carries the run's start, because Docker gives an image built from its cache the creation time of the cached layers.
export const runImageName = (repository: RunImageRepository, startedMs: number) =>
  `${repository}:run-${startedMs}-${randomBytes(8).toString("hex")}`;

export const runImageLabels = (name: string) => ({ [runImageLabel]: name });

export interface FoundImage {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly hasContainer: boolean;
}

export const isRunImage = (
  repository: RunImageRepository,
  { name, labels }: Pick<FoundImage, "name" | "labels">,
) => startOf(repository, name) !== undefined && labels[runImageLabel] === name;

export const leftRunImages = (
  repository: RunImageRepository,
  images: ReadonlyArray<FoundImage>,
  nowMs: number,
): ReadonlyArray<string> =>
  images
    .filter(
      (image) =>
        isRunImage(repository, image) &&
        nowMs - Number(startOf(repository, image.name)) > runImageLeftAfterMs &&
        !image.hasContainer,
    )
    .map(({ name }) => name);
