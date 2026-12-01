import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Observed = Schema.Struct({
  tagged: Schema.String,
  garbled: Schema.String,
  answered: Schema.String,
  asked: Schema.Record(Schema.String, Schema.Number),
});

layer(NodeServices.layer, { excludeTestServices: true })(
  "The deploy step that resumes Cloud's app domains",
  (it) => {
    it.effect(
      "names the failure the control route answered, says only the status when the answer names nothing, and resumes on a 204",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["apps/hosted/cloud/testing/app-domains-lifecycle.ts"]),
          );
          const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Observed))(
            output.trim().split("\n").at(-1) ?? "",
          );
          expect(seen.tagged, "a 503 naming its failure is named in the deploy's error").toBe(
            "Could not resume app domains: HTTP 503 (CoordinatorUnreachable)",
          );
          expect(seen.garbled, "a 503 whose body names nothing gives the status alone").toBe(
            "Could not resume app domains: HTTP 503",
          );
          expect(seen.answered, "a 204 resumes").toBe("resumed");
          expect(
            seen.asked,
            "each failing answer is asked eleven times, the first try and ten retries; a 204 once",
          ).toEqual({ tagged: 11, garbled: 11, answered: 1 });
        }),
    );
  },
);
