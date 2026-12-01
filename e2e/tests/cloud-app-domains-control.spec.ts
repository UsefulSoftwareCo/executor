import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Answer = Schema.Struct({ status: Schema.Number, body: Schema.String });
const Observed = Schema.Struct({
  resume: Answer,
  drain: Answer,
  wrongBearer: Answer,
  logged: Schema.Array(Schema.Struct({ level: Schema.String, message: Schema.String })),
});

layer(NodeServices.layer, { excludeTestServices: true })(
  "Cloud's control route that resumes and drains app domains",
  (it) => {
    it.effect(
      "answers a failed resume or drain with 503 naming what failed, logs the failure, and still answers a wrong bearer 404",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["apps/hosted/cloud/testing/app-domains-control.ts"]),
          );
          const observed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Observed))(
            output.trim().split("\n").at(-1) ?? "",
          );
          expect(
            { resume: observed.resume, drain: observed.drain },
            "each failed operation answers 503 with the failure's name and nothing else",
          ).toEqual({
            resume: { status: 503, body: JSON.stringify({ failure: "CoordinatorUnreachable" }) },
            drain: { status: 503, body: JSON.stringify({ failure: "TypeError" }) },
          });
          expect(observed.wrongBearer, "a wrong bearer is still answered 404 with no body").toEqual(
            { status: 404, body: "" },
          );
          expect(
            observed.logged
              .filter((line) => line.level === "Error")
              .map((line) => line.message.split(" ").slice(0, 4).join(" ")),
            "each failed operation logs an error line naming it",
          ).toEqual(["App domain resume failed", "App domain drain failed"]);
        }),
    );
  },
);
