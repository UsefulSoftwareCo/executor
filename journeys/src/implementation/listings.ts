import { Effect, FileSystem, Path } from "effect";
import type { Journey, JourneyProblem } from "../contracts/journey.ts";
import { randomlyOrdered } from "../contracts/listings.ts";

export { randomlyOrdered };

const indentOf = (line: string) => line.length - line.trimStart().length;

const hasSiblings = (tree: string, items: string) => {
  const lines = tree.split("\n");
  return lines.some((line, index) => {
    if (!line.trimStart().startsWith(`- ${items}`)) return false;
    const indent = indentOf(line);
    for (const next of lines.slice(index + 1)) {
      if (indentOf(next) < indent) return false;
      if (indentOf(next) === indent) return next.trimStart().startsWith(`- ${items}`);
    }
    return false;
  });
};

export const undeclaredOrder = (tree: string, declared: string | undefined) =>
  randomlyOrdered.flatMap((listing) =>
    declared !== listing.items && hasSiblings(tree, listing.items)
      ? [
          `shows two or more ${listing.items}…" items, which the product orders at random (${listing.because}); declare unordered: { items: '${listing.items}', because: … } on this checkpoint`,
        ]
      : [],
  );

export const checkRecordedOrder = (root: string, journeys: ReadonlyArray<Journey>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const problems: Array<JourneyProblem> = [];
    for (const journey of journeys)
      for (const checkpoint of journey.checkpoints) {
        const file = path.join(
          root,
          "journeys/test/__journeys__",
          journey.id,
          `${checkpoint.id}.aria.yml`,
        );
        const tree = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
        for (const message of undeclaredOrder(tree, checkpoint.unordered?.items))
          problems.push({ journey: journey.id, message: `checkpoint ${checkpoint.id} ${message}` });
      }
    return problems;
  });
