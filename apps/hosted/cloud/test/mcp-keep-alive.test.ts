import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { idleFor } from "../testing/keep-alive-handover.ts";
import declarations from "./mcp-keep-alive.verifies.ts";

const Version = Schema.Literals(["old", "new"]);

tests(declarations, {
  "somebody-always-speaks": property(
    { gateway: Version, session: Version },
    ({ gateway, session }) =>
      Effect.gen(function* () {
        const written = yield* idleFor(61, gateway, session);
        expect(written.client).toBeGreaterThanOrEqual(12);
        expect(written.client).toBeLessThanOrEqual(24);
        expect(written.session).toBe(gateway === "new" && session === "new" ? 0 : 12);
      }),
    { runs: 24 },
  ),
});
