import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { scenarios } from "../test-plan.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";

const Refusal = Schema.Struct({
  case: Schema.Literals(["files", "commit"]),
  refused: Schema.Struct({ outcome: Schema.String, tag: Schema.optional(Schema.String) }),
  before: Schema.Number,
  after: Schema.Number,
});

const refusal = (name: "files" | "commit") =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner,
      evidence = yield* Evidence;
    const output = yield* processes.string(
      ChildProcess.make(
        "node",
        ["packages/sdk/scripts/off-refusal-sequence-fixture.ts", "--case", name],
        { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" }, extendEnv: false },
      ),
    );
    const result = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(
      output.trim().split("\n").at(-1) ?? "",
    );
    yield* evidence.json(`off-refusal-${name}.json`, result);
    return result;
  });

layer(TestLive, { excludeTestServices: true })("Setting-off refusal", (it) => {
  it.effect(scenarios.appsOffRefusalChangesNothing.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        for (const name of ["files", "commit"] as const) {
          const result = yield* refusal(name);
          expect(result.refused, `a new-format redeploy by ${name} is refused`).toEqual({
            outcome: "refused",
            tag: "VersionBuildFailed",
          });
          expect(
            result.after,
            `and the refusal by ${name} leaves the app's deploy order as it was`,
          ).toBe(result.before);
        }
      }),
    ),
  );
});
