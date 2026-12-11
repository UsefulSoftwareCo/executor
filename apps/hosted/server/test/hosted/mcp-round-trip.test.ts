import { expect } from "@effect/vitest";
import { hostedProduct, hostedTestHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./mcp-round-trip.verifies.ts";

const product = hostedProduct();

tests(declarations, {
  "lists-tools-then-skills": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const mcp = yield* host.mcp;
      const tools = yield* mcp.listTools;
      yield* Effect.promise(() =>
        expect(
          JSON.stringify(
            tools.map((tool) => tool.name),
            null,
            2,
          ),
        ).toMatchFileSnapshot(`./__snapshots__/${product}/mcp-tools.txt`),
      );
      const result = yield* mcp.callTool("skills", {});
      expect(host.normaliser.value(result)).toMatchObject({ isError: false });
      expect(host.normaliser.value(result)).toHaveProperty("structuredContent");
    }),
});
