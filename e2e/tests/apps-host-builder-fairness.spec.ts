import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Answered = Schema.Array(
  Schema.Struct({
    label: Schema.String,
    owner: Schema.String,
    ms: Schema.Number,
    answer: Schema.Literals(["built", "refused", "unavailable"]),
    message: Schema.String,
  }),
);

const callerGivesUpMs = 300_000;
const vendorManifest = ".local/test-runtime/apps-host/vendor/supported.json";

layer(NodeServices.layer, { excludeTestServices: true })("The shared app builder", (it) => {
  it.effect(
    "while one owner has three builds whose dependency metadata never finishes, another owner's ordinary build runs after at most the one build already running and is built, and each of the first owner's builds is refused by the builder before the caller gives up",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        expect(
          yield* fs.exists(vendorManifest),
          `The builder harness needs the shipped vendor sets at ${vendorManifest}, so that no build of it reaches a registry: run bun run e2e:vendor (part of bun run e2e:prepare) first.`,
        ).toBe(true);
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/apps-host/testing/builder-fairness.ts"]),
        );
        const answered = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Answered))(
          output.trim().split("\n").at(-1) ?? "",
        );
        const byLabel = new Map(answered.map((build) => [build.label, build]));
        const first = byLabel.get("hung 1");
        const ordinary = byLabel.get("ordinary");
        expect(ordinary?.answer, JSON.stringify(answered)).toBe("built");
        expect(
          ordinary?.ms,
          "the other owner waits for the one build already running, not for every build queued before it",
        ).toBeLessThan((first?.ms ?? 0) + 30_000);
        for (const label of ["hung 1", "hung 2", "hung 3"]) {
          const hung = byLabel.get(label);
          expect(
            hung?.answer,
            `${label} is refused by the builder, not left for the caller to give up on: ${JSON.stringify(hung)}`,
          ).toBe("refused");
          expect(hung?.ms, `${label} answers before the caller gives up`).toBeLessThan(
            callerGivesUpMs,
          );
        }
      }),
    9 * 60_000,
  );
});
