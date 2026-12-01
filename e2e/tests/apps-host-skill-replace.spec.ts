import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const Observed = Schema.fromJsonString(
  Schema.Struct({
    served: Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String })),
    replaced: Schema.Array(Schema.String),
    shadowed: Schema.Array(Schema.String),
    withoutCatalog: Schema.Struct({
      served: Schema.Array(Schema.String),
      replaced: Schema.Array(Schema.String),
    }),
  }),
);

layer(NodeServices.layer, { excludeTestServices: true })(
  "A packaged skill and an app's skill catalog",
  (it) => {
    it.effect(
      "a skill of the same name in the app's skill catalog replaces the packaged one: the catalog's is served, listed once, and the replacement is named",
      () =>
        Effect.gen(function* () {
          const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
          const output = yield* processes.string(
            ChildProcess.make("node", ["packages/apps-host/testing/skill-replace.ts"]),
          );
          const observed = yield* Schema.decodeUnknownEffect(Observed)(
            output.trim().split("\n").at(-1) ?? "",
          );
          expect(
            observed.served.filter((skill) => skill.name === "refunds"),
            "the listing shows one refunds skill, the catalog's",
          ).toEqual([{ name: "refunds", description: "refunds, from the app's skill catalog" }]);
          expect(
            observed.served.map((skill) => skill.name),
            "every other packaged skill stays, the generated tools skill first",
          ).toEqual(["tools", "billing", "refunds", "guides"]);
          expect(observed.replaced, "the replaced packaged skill is named").toEqual(["refunds"]);
          expect(
            observed.served.find((skill) => skill.name === "tools")?.description,
            "a catalog skill named like the generated tools skill does not replace it",
          ).toBe("tools, from the app's instructions");
          expect(observed.shadowed).toEqual(["tools"]);
          expect(
            observed.withoutCatalog,
            "with no catalog the packaged skill is served as before",
          ).toEqual({ served: ["refunds, from the packaged skills/ folder"], replaced: [] });
        }),
    );
  },
);
