import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { largeMessageBytes, mcpRequestSize } from "../src/implementation/mcp-request-method.ts";
import declarations from "./mcp-message-sizes.verifies.ts";

const length = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 * largeMessageBytes }));

tests(declarations, {
  "only-large-sizes": property(
    { length },
    ({ length }) =>
      Effect.sync(() => {
        expect(mcpRequestSize("x".repeat(length))).toEqual(
          length < largeMessageBytes ? {} : { "executor.mcp.request_chars": length },
        );
      }),
    {
      regressions: {
        "just under": { length: largeMessageBytes - 1 },
        "at the limit": { length: largeMessageBytes },
      },
    },
  ),
});
