import { checkDefaultAppAbsent } from "../src/implementation/default-app.ts";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, FileSystem, Path } from "effect";
import { featureMap } from "../src/features/index.ts";
import { blocked, journeys } from "../src/journeys/index.ts";
import { checkBreaks } from "../src/implementation/breaks.ts";
import { checkRecordedOrder } from "../src/implementation/listings.ts";
import { checkFeatureMap } from "../src/implementation/check.ts";
import { renderCoverage, renderCoverageCounts } from "../src/implementation/coverage.ts";
import { checkJourneys, renderBehaviorIds } from "../src/implementation/journey-check.ts";
import { renderFeatureCounts, renderFeatureMap } from "../src/implementation/render.ts";
import { staleOutputs } from "../src/implementation/generated.ts";

const checking = process.argv.slice(2).includes("--check");

NodeRuntime.runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const problems = checkFeatureMap(featureMap);
    if (problems.length > 0) {
      for (const problem of problems)
        yield* Console.error(`${problem.feature ?? "feature map"}: ${problem.message}`);
      yield* Console.error(
        `The feature map has ${problems.length} problems; fix them in journeys/src/features.`,
      );
      process.exitCode = 1;
      return;
    }
    const journeyProblems = checkJourneys(featureMap, journeys, blocked);
    if (journeyProblems.length > 0) {
      for (const problem of journeyProblems)
        yield* Console.error(`${problem.journey ?? "journeys"}: ${problem.message}`);
      yield* Console.error(
        `The journeys have ${journeyProblems.length} problems; fix them in journeys/src/journeys.`,
      );
      process.exitCode = 1;
      return;
    }
    const root = path.join(import.meta.dirname, "..", "..");
    const orderProblems = yield* checkRecordedOrder(root, journeys);
    if (orderProblems.length > 0) {
      for (const problem of orderProblems)
        yield* Console.error(`${problem.journey ?? "journeys"}: ${problem.message}`);
      yield* Console.error(
        `The journeys' recordings have ${orderProblems.length} problems; declare the order in journeys/src/journeys.`,
      );
      process.exitCode = 1;
      return;
    }
    const defaultAppProblems = yield* checkDefaultAppAbsent(root, journeys);
    if (defaultAppProblems.length > 0) {
      for (const problem of defaultAppProblems)
        yield* Console.error(`${problem.journey ?? "journeys"}: ${problem.message}`);
      yield* Console.error(
        `The journeys' recordings have ${defaultAppProblems.length} problems with the default app.`,
      );
      process.exitCode = 1;
      return;
    }
    const breakProblems = yield* checkBreaks(root, journeys);
    if (breakProblems.length > 0) {
      for (const problem of breakProblems)
        yield* Console.error(`${problem.journey ?? "breaks"}: ${problem.message}`);
      yield* Console.error(
        `The journeys' breaks have ${breakProblems.length} problems; fix them in journeys/breaks. Prove a break with \`bun run journeys:breaks <journey>\`.`,
      );
      if (checking) {
        process.exitCode = 1;
        return;
      }
    }
    const leaving = journeys.filter((journey) => (journey.leavesOut ?? []).length > 0);
    if (leaving.length > 0) {
      const items = [...new Set(leaving.flatMap((journey) => journey.leavesOut ?? []))].toSorted();
      yield* Console.log(
        `${leaving.length} journeys leave out ${items.join(", ")} until the product says when a new organization's provisioning has finished: ${leaving.map((journey) => journey.id).join(", ")}.`,
      );
    }
    const outputs = [
      { file: "surface/features.md", content: renderFeatureMap(featureMap) },
      { file: "surface/journeys.md", content: renderCoverage(featureMap, journeys, blocked) },
      { file: "journeys/src/generated/behaviors.ts", content: renderBehaviorIds(featureMap) },
    ];
    if (checking) {
      for (const message of yield* staleOutputs(root, outputs)) {
        yield* Console.error(message);
        process.exitCode = 1;
      }
      return;
    }
    for (const output of outputs) {
      const target = path.join(root, output.file);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, output.content);
      yield* Console.log(`Wrote ${output.file}.`);
    }
    yield* Console.log(
      `\n${renderFeatureCounts(featureMap)}\n\n${renderCoverageCounts(featureMap, journeys, blocked)}`,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
