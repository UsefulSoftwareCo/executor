import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Observed = Schema.fromJsonString(
  Schema.Struct({
    secret: Schema.String,
    refused: Schema.Array(Schema.String),
    data: Schema.String,
    logged: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);

layer(NodeServices.layer, { excludeTestServices: true })("Refusing an icon", (it) => {
  it.effect(
    "a refused icon's reason names what was wrong without repeating any of the icon's own text",
    () =>
      Effect.gen(function* () {
        const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
        const output = yield* processes.string(
          ChildProcess.make("node", ["packages/apps-host/testing/icon-refusals.ts"]),
        );
        const observed = yield* Schema.decodeUnknownEffect(Observed)(
          output.trim().split("\n").at(-1) ?? "",
        );
        expect(observed.refused, "every hostile SVG is refused").not.toContain("kept");
        expect(observed.logged, "every refused icon is logged once").toHaveLength(4);
        expect(
          JSON.stringify(observed.logged),
          "the logged fields carry no query, path, user info or data of a refused icon",
        ).not.toContain(observed.secret);
        expect(observed.logged.map((entry) => [entry["position"], entry["kind"]])).toEqual([
          [0, "https"],
          [1, "https"],
          [2, "https"],
          [3, "data"],
        ]);
        expect(observed.logged[0]?.["origin"]).toBe("https://cdn.example");
        for (const reason of [...observed.refused, observed.data])
          expect(reason, "the reason carries none of the icon's text").not.toContain(
            observed.secret,
          );
      }),
  );
});
