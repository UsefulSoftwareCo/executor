import { expect } from "@effect/vitest";
import { localHost, property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { appEnginePorts, newFormatEngine } from "../testing/listening-ports.ts";
import declarations from "./listening-ports.verifies.ts";

tests(declarations, {
  "one-port-per-engine": property(
    {},
    () =>
      Effect.gen(function* () {
        const ports = yield* appEnginePorts;
        yield* localHost;
        yield* newFormatEngine;
        const engines = yield* ports;
        expect(engines).toHaveLength(2);
        for (const open of engines) expect(open).toHaveLength(1);
      }),
    { runs: 1 },
  ),
});
