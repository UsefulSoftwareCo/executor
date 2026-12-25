import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { productionWorkers } from "../testing/production-workers.ts";
import declarations from "./invocation-logs.verifies.ts";

const tail = "InvocationTelemetry";
const unlogged = "AppsOutbound";

const logged = (invocationLogs: boolean) => ({
  enabled: true,
  redactQueryString: true,
  logs: { enabled: true, invocationLogs, persist: true },
});

tests(declarations, {
  "off-only-on-the-tail-worker": property(
    {},
    () =>
      Effect.gen(function* () {
        const workers = yield* productionWorkers;
        expect(workers.map(({ id }) => id)).toEqual(
          expect.arrayContaining([
            "AppOutbound",
            "AppOutboundRelay",
            "Edge",
            "OAuthRenewals",
            tail,
            unlogged,
          ]),
        );
        expect(workers.find(({ id }) => id === tail)).toEqual({
          id: tail,
          observability: logged(false),
          tailConsumers: [],
        });
        for (const { id, observability } of workers)
          if (id === unlogged) expect({ id, observability }).toEqual({ id });
          else if (id !== tail)
            expect({ id, observability }).toMatchObject({ id, observability: logged(true) });
      }),
    { runs: 1 },
  ),
});
