import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { productionWorkers } from "../testing/production-workers.ts";
import declarations from "./trace-sampling.verifies.ts";

const sampled = [
  "Api",
  "AppData",
  "AppPages",
  "AppsCapabilities",
  "AppsControl",
  "AppsHost",
  "Marketing",
  "McpServer",
];

const logged = {
  enabled: true,
  redactQueryString: true,
  logs: { enabled: true, invocationLogs: true, persist: true },
};

const traced = (id: string) => ({
  id,
  observability: {
    ...logged,
    traces: {
      enabled: true,
      headSamplingRate: sampled.includes(id) ? 0.01 : 1,
      persist: true,
      destinations: [],
    },
  },
  tailConsumers: ["InvocationTelemetry"],
});

const untraced = {
  AppOutbound: logged,
  AppOutboundRelay: logged,
  AppsOutbound: undefined,
  Edge: logged,
  InvocationTelemetry: { ...logged, logs: { ...logged.logs, invocationLogs: false } },
  OAuthRenewals: logged,
  YouTubeShare: logged,
};

tests(declarations, {
  "only-the-busiest-workers-are-sampled": property(
    {},
    () =>
      Effect.gen(function* () {
        const workers = yield* productionWorkers;
        const ids = workers.map(({ id }) => id);
        expect(ids).toEqual(expect.arrayContaining([...sampled, ...Object.keys(untraced)]));
        for (const worker of workers)
          expect(worker).toEqual(
            Object.hasOwn(untraced, worker.id)
              ? {
                  id: worker.id,
                  observability: untraced[worker.id as keyof typeof untraced],
                  tailConsumers: [],
                }
              : traced(worker.id),
          );
      }),
    { runs: 1 },
  ),
});
