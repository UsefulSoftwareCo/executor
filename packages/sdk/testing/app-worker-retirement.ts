import type { ExportedHandler, WorkerLoader } from "@cloudflare/workers-types";
import { retireMethod } from "@executor-js/app-data/worker-bundle";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { strictEqual } from "node:assert";
import { defaultAppWorkerIdleSeconds } from "../src/contracts/app-workers.ts";
import { makeAppWorkerResidency, namedWorker } from "../src/implementation/app-worker-residency.ts";

export default {
  async test(_, { LOADER }) {
    const name = "idle-app";
    let loads = 0;
    const generation = Effect.promise(async () => {
      const worker = LOADER.get(name, () => ({
        compatibilityDate: "2026-07-30",
        mainModule: "app.js",
        modules: {
          "app.js": `import * as workers from "cloudflare:workers";
            export default class extends workers.WorkerEntrypoint {
              fetch() { return new Response("${++loads}"); }
              ${retireMethod}
            }`,
        },
      }));
      return (await worker.getEntrypoint().fetch("https://app.internal/")).text();
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const residency = makeAppWorkerResidency({
          limit: 1,
          idleSeconds: defaultAppWorkerIdleSeconds,
        });
        const sweeps: Promise<unknown>[] = [];
        const worker = namedWorker(LOADER, name);
        const unloaded: boolean[] = [];
        const hold = residency.hold(
          name,
          {
            ...worker,
            run: worker.run.pipe(Effect.tap((ok) => Effect.sync(() => unloaded.push(ok)))),
          },
          (task) => sweeps.push(task),
        );
        const release = yield* hold;
        strictEqual(yield* generation, "1");
        yield* release;
        yield* TestClock.adjust("4 minutes");
        const finish = yield* hold;
        yield* TestClock.adjust("1 minute");
        strictEqual(yield* generation, "1");
        yield* finish;
        yield* TestClock.adjust("299 seconds");
        strictEqual(yield* generation, "1");
        yield* TestClock.adjust("1 second");
        yield* Effect.promise(() => Promise.all(sweeps));
        strictEqual(yield* generation, "2");
        strictEqual(unloaded.length, 1);
        strictEqual(unloaded[0], true);
      }).pipe(Effect.provide(TestClock.layer())),
    );
  },
} satisfies ExportedHandler<{ LOADER: WorkerLoader }>;
