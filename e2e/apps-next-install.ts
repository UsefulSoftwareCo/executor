import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// external: packages/apps-next is outside the root workspace (it pins its own Effect), so the suites that bundle it install it first.
const install = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make("bun", ["install", "--cwd", "packages/apps-next", "--frozen-lockfile"], {
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  if (exitCode !== 0)
    return yield* Effect.die(new Error(`bun install in packages/apps-next exited ${exitCode}`));
});

export default function setup() {
  // oxlint-disable-next-line executor/no-manual-effect-runtime-in-tests -- Vitest's globalSetup must return a Promise
  return Effect.runPromise(install.pipe(Effect.scoped, Effect.provide(NodeServices.layer)));
}
