import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { exportProblems } from "../src/contracts/public-export.ts";
import { exportedContentProblems, exportedEntries } from "../src/implementation/public-export.ts";

const root = process.cwd();

const program = Effect.gen(function* () {
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const run = {
    must: (
      command: string,
      args: ReadonlyArray<string>,
      options: { readonly input?: string } = {},
    ) =>
      processes.string(
        ChildProcess.make(command, args, {
          cwd: root,
          stdin:
            options.input === undefined
              ? "ignore"
              : Stream.make(new TextEncoder().encode(options.input)),
        }),
      ),
  };
  const tree = (yield* run.must("git", ["-C", root, "write-tree"])).trim();
  const { kept } = yield* exportedEntries(run, root, tree);
  const problems = [
    ...exportProblems(kept),
    ...(yield* exportedContentProblems(run, root, tree, kept)),
  ];
  if (problems.length > 0) {
    yield* Console.error(
      `The public export would be refused. A new root file that may be public goes in publicExportAllowed in ci/src/contracts/public-export.ts:\n  ${problems.join("\n  ")}`,
    );
    process.exitCode = 1;
    return;
  }
  yield* Console.log(
    `${kept.length} tracked files would be exported, all in the allowed set of public paths; none holds an account subdomain, a tailnet address or a home directory`,
  );
});

program.pipe(Effect.provide(NodeServices.layer), Effect.runPromise);
