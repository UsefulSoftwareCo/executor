import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { failedDeploys, failedDeploysDatabase } from "../testing/failed-deploys.ts";
import declarations from "./failed-deploys.verifies.ts";

tests(declarations, {
  "a-kept-format-is-no-unchanged-app": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* failedDeploys;
        const released = yield* host.create("Released");
        const compile = yield* host.deploy(released, "compile");
        expect(compile.recovery?.action).toContain("This deploy created and changed nothing.");
        expect((yield* host.deploy(released, "out of memory")).failed).toBe("BuildMemoryExceeded");

        yield* host.keepsClaimedFormats;
        const kept = yield* host.create("Kept");
        const refused = yield* host.deploy(kept, "compile");
        expect(refused.message).toContain("Expected a value");
        expect(refused.recovery).toBeUndefined();
        const memory = yield* host.deploy(kept, "out of memory");
        expect(memory.failed).toBe("VersionBuildFailed");
        expect(memory.message).toContain("needed more memory");
        expect(memory.recovery).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(failedDeploysDatabase)),
    { runs: 1 },
  ),
});
