import { expect } from "@effect/vitest";
import { hostedProduct, selfHostWithExecutor1Volume, tests } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./self-host-executor-1-data.verifies.ts";

type Seen = Effect.Success<ReturnType<typeof selfHostWithExecutor1Volume>>;

const expectRefused = (seen: Seen) => {
  expect(seen.log).toContain("Executor did not start, and it changed nothing in your data.");
  expect(seen.log).toContain(`ghcr.io/usefulsoftwareco/executor-selfhost:${seen.executor1},`);
  expect(seen.log).toContain("a new, empty volume at /app/data");
  expect(seen.status).toBe(503);
  expect(seen.body).toContain("The server's logs say what to do.");
  expect(seen.healthy).toBe(false);
  expect(seen.after).toBe(seen.before);
};

tests(declarations, {
  "stops-on-executor-1-data": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "self-host") return;
      for (const state of ["stopped", "killed"] as const)
        expectRefused(yield* selfHostWithExecutor1Volume({ state, dataDirectory: "/data" }));
    }),

  "stops-as-a-new-server-beside-it": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "self-host") return;
      expectRefused(yield* selfHostWithExecutor1Volume({ state: "killed" }));
    }),

  "starts-with-its-own-data": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "self-host") return;
      const seen = yield* selfHostWithExecutor1Volume({ state: "stopped", alreadyUsed: true });
      expect(seen.log).toContain("/data also holds data from Executor 1.");
      expect(seen.log).not.toContain("Executor did not start");
      expect(seen.status).toBe(200);
      expect(seen.healthy).toBe(true);
      expect(seen.after).toBe(seen.before);
    }),
});
