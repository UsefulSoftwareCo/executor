import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, FileSystem, Path } from "effect";
import { loadPolicy } from "../src/implementation/load.ts";

const checking = process.argv.slice(2).includes("--check");

NodeRuntime.runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = process.cwd();
    const { problems, outputs, counts, tests } = yield* loadPolicy(root);
    for (const output of outputs) {
      const target = path.join(root, output.file);
      const committed = (yield* fs.exists(target)) ? yield* fs.readFileString(target) : undefined;
      if (committed === output.content) continue;
      if (checking) {
        yield* Console.error(`${output.file} is stale. Run \`bun run tests\` to regenerate it.`);
        process.exitCode = 1;
        continue;
      }
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, output.content);
      yield* Console.log(`Wrote ${output.file}.`);
    }
    if (problems.length > 0) {
      for (const problem of problems) yield* Console.error(`${problem.where}: ${problem.message}`);
      yield* Console.error(
        `The tests break the test policy in ${problems.length} places; see AGENTS.md "Tests".`,
      );
      process.exitCode = 1;
      return;
    }
    if (!checking) yield* Console.log(`\n${counts}\n`);
    yield* Console.log(`${tests.length} tests declare what they verify and ship a break.`);
  }).pipe(Effect.provide(NodeServices.layer)),
);
