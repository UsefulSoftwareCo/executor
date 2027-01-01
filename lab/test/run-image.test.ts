import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  leftRunImages,
  runImageLabels,
  runImageLeftAfterMs,
  runImageName,
  type FoundImage,
} from "../src/contracts/run-image.ts";
import declarations from "./run-image.verifies.ts";

const now = Date.UTC(2027, 0, 1);
const Duration = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 * 86_400_000 }));

const imageOf = (startedMs: number): FoundImage => {
  const name = runImageName(startedMs);
  return { name, labels: runImageLabels(name), hasContainer: false };
};
const named = (image: FoundImage, name: string): FoundImage => ({
  ...image,
  name,
  labels: runImageLabels(name),
});

const kept = (left: FoundImage, other: FoundImage, startedMs: number, youngMs: number) => ({
  "no labels": { ...left, labels: {} },
  "only the label of every lab image": { ...left, labels: { "executor-lab": "self-host" } },
  "another run's mark": { ...left, labels: other.labels },
  "somebody's own name for a run's image": { ...left, name: "somebody/app:latest" },
  "an image without a name": { ...left, name: "<none>:<none>" },
  "the name all runs once shared": named(left, "executor-lab-selfhost:local"),
  "the image that warms the build": named(left, "executor-lab-selfhost:warm-after"),
  "a journeys image": named(left, "executor-lab-journeys:0123456789ab"),
  "the same name in a registry": named(left, `registry.example/${left.name}`),
  "a longer name": named(left, `${left.name}-kept`),
  "a name without a random part": named(left, `executor-lab-selfhost:run-${startedMs}`),
  "a container uses it": { ...left, hasContainer: true },
  "a run that started just now": imageOf(now),
  "a run of exactly a day": imageOf(now - runImageLeftAfterMs),
  "a run of less than a day": imageOf(now - (youngMs % runImageLeftAfterMs)),
  "a run whose clock is ahead": imageOf(now + youngMs),
});

tests(declarations, {
  "each-run-names-its-own-image": property(
    { laterMs: Schema.Array(Duration).check(Schema.isMaxLength(5)) },
    ({ laterMs }) =>
      Effect.sync(() => {
        const startedMs = now - runImageLeftAfterMs - 366 * 86_400_000;
        const starts = [startedMs, startedMs, ...laterMs.map((later) => startedMs + later)];
        const images = starts.map(imageOf);
        const names = images.map(({ name }) => name);
        expect(new Set(names).size).toBe(names.length);
        expect(leftRunImages(images, now)).toEqual(names);
      }),
  ),
  "only-images-of-killed-runs-are-removed": property(
    { overdueMs: Duration, youngMs: Duration },
    ({ overdueMs, youngMs }) =>
      Effect.sync(() => {
        const startedMs = now - runImageLeftAfterMs - overdueMs;
        const left = imageOf(startedMs);
        const other = imageOf(startedMs);
        for (const [why, image] of Object.entries(kept(left, other, startedMs, youngMs)))
          expect([why, leftRunImages([image], now)]).toEqual([why, []]);
        const all = [left, ...Object.values(kept(left, other, startedMs, youngMs)), other];
        expect(leftRunImages(all, now)).toEqual([left.name, other.name]);
      }),
  ),
});
