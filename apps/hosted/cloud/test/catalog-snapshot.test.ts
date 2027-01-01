import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { listed, listedOnBun, type Listed } from "../testing/catalog-snapshot.ts";
import declarations from "./catalog-snapshot.verifies.ts";

const sizes = [4, 8, 14].map((mebibytes) => mebibytes * 1024 * 1024);
const same = ({ wanted }: Listed) => ({
  wanted,
  read: wanted,
  answered: wanted,
  added: wanted,
});

tests(declarations, {
  "large-files-are-whole": property(
    {},
    () =>
      Effect.gen(function* () {
        const onNode = yield* Effect.forEach(sizes, listed);
        expect(onNode).toEqual(onNode.map(same));
        expect(yield* listedOnBun(sizes)).toEqual(onNode);
      }),
    { runs: 1 },
  ),
});
