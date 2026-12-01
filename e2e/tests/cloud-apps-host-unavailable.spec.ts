import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Attempt = Schema.Struct({
  tag: Schema.String,
  mentions: Schema.String,
  answered: Schema.String,
  retryable: Schema.Boolean,
});

layer(NodeServices.layer, { excludeTestServices: true })(
  "Cloud's app host when its Worker does not answer properly",
  (it) => {
    it.effect(
      "a deploy step whose builder or host binding throws, answers an HTML error page or answers 200 that is not JSON is the retryable 503 AppHostUnavailable, naming what came back",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["apps/hosted/cloud/testing/apps-host-unavailable.ts"]),
          );
          const observed = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(
              Schema.Struct({
                results: Schema.Record(Schema.String, Attempt),
                reached: Schema.Array(Schema.String),
                status: Schema.Number,
              }),
            ),
          )(output.trim().split("\n").at(-1) ?? "");
          expect(observed.status).toBe(503);
          expect(Object.keys(observed.results).sort()).toEqual([
            "builderHtml500",
            "builderNotJson",
            "builderThrows",
            "hostHtml500",
            "hostNotJson",
            "hostThrows",
          ]);
          for (const [mode, attempt] of Object.entries(observed.results)) {
            expect(attempt.tag, mode).toBe("AppsHostUnavailable");
            expect(attempt.answered, mode).toBe("AppHostUnavailable");
            expect(attempt.retryable, mode).toBe(true);
          }
          expect(observed.results.builderThrows?.mentions).toContain("Network connection lost");
          expect(observed.results.hostHtml500?.mentions).toContain("answered 500");
          expect(observed.results.hostNotJson?.mentions).toContain("was not JSON");
          expect(observed.reached.filter((path) => path.startsWith("builder:")).length).toBe(3);
          expect(observed.reached.filter((path) => path.startsWith("host:")).length).toBe(3);
        }),
    );
  },
);
