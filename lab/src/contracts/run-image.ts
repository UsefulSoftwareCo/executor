import { randomBytes } from "node:crypto";

export const runImageRepository = "executor-lab-selfhost";
export const runImageLabel = "executor-lab.run-image";

export const runImageLeftAfterMs = 24 * 60 * 60_000;

const runImage = /^executor-lab-selfhost:run-(\d{13})-[0-9a-f]{16}$/u;

// external: the name carries the run's start, because Docker gives an image built from its cache the creation time of the cached layers.
export const runImageName = (startedMs: number) =>
  `${runImageRepository}:run-${startedMs}-${randomBytes(8).toString("hex")}`;

export const runImageLabels = (name: string) => ({ [runImageLabel]: name });

export interface FoundImage {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly hasContainer: boolean;
}

export const isRunImage = ({ name, labels }: Pick<FoundImage, "name" | "labels">) =>
  runImage.test(name) && labels[runImageLabel] === name;

export const leftRunImages = (
  images: ReadonlyArray<FoundImage>,
  nowMs: number,
): ReadonlyArray<string> =>
  images
    .filter(
      (image) =>
        isRunImage(image) &&
        nowMs - Number(runImage.exec(image.name)?.[1]) > runImageLeftAfterMs &&
        !image.hasContainer,
    )
    .map(({ name }) => name);
