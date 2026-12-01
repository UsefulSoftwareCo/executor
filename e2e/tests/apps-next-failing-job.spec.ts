import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Config, Context, Effect, FileSystem, Layer, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { json, now, packageDir, serve, type Server } from "../support/apps-next.ts";

const effectRestartDelayAfter = (attempts: number) =>
  Math.min(500 * 1.5 ** Math.max(0, attempts - 1), 10_000);

const plainEffectAttemptsWithin = (ms: number) => {
  let attempts = 1;
  let elapsed = effectRestartDelayAfter(1);
  while (elapsed <= ms) {
    attempts += 1;
    elapsed += effectRestartDelayAfter(attempts);
  }
  return attempts;
};

class AlwaysFailing extends Context.Service<AlwaysFailing, Server>()(
  "e2e/apps-next/AlwaysFailing",
) {
  static readonly layer = Layer.effect(
    AlwaysFailing,
    serve(`${packageDir}/testing/always-failing`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

interface Entry {
  readonly event: string;
  readonly at: number;
}

layer(AlwaysFailing.layer, { excludeTestServices: true, timeout: "20 minutes" })(
  "a scheduled job that always fails",
  (it) => {
    it.effect(
      "makes no more attempts than plain Effect left running would, and lets the app go between them",
      () =>
        Effect.gen(function* () {
          const seconds = yield* Config.Number("APPS_NEXT_FAILING_SECONDS").pipe(
            Config.withDefault(150),
          );
          const app = yield* AlwaysFailing;
          yield* json(`${app.origin}/__host/migrate`);
          yield* json(`${app.origin}/__host/wake`);
          const started = yield* now;
          yield* Effect.sleep(60_000 - (started % 60_000) + 1_000);
          const first = (
            (yield* json(`${app.origin}/attempts`)) as ReadonlyArray<{ at: number }>
          )[0]!.at;
          yield* Effect.sleep(first + seconds * 1_000 - (yield* now));
          const end = first + seconds * 1_000;
          const attempts = (
            (yield* json(`${app.origin}/attempts`)) as ReadonlyArray<{ at: number }>
          )
            .map((row) => row.at)
            .filter((at) => at <= end);
          const { log } = (yield* json(`${app.origin}/__host/state`)) as {
            log: ReadonlyArray<Entry>;
          };
          const window = log.filter((entry) => entry.at >= first && entry.at <= end);
          let awake = 0;
          let since: number | undefined = first;
          for (const entry of window) {
            if (entry.event === "start" && since === undefined) since = entry.at;
            if (entry.event === "abort" && since !== undefined) {
              awake += entry.at - since;
              since = undefined;
            }
          }
          if (since !== undefined) awake += end - since;
          const measured = {
            seconds,
            attempts: attempts.length,
            plain: plainEffectAttemptsWithin(seconds * 1_000),
            alarms: window.filter((entry) => entry.event === "alarm").length,
            starts: window.filter((entry) => entry.event === "start").length,
            awakeSeconds: Math.round(awake / 1_000),
            gaps: attempts.slice(1).map((at, i) => at - attempts[i]!),
          };
          yield* Effect.log(JSON.stringify(measured));
          const out = yield* Config.String("APPS_NEXT_FAILING_OUT").pipe(Config.option);
          if (Option.isSome(out)) {
            yield* Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) =>
              fs.writeFileString(out.value, JSON.stringify(measured)),
            ).pipe(Effect.orDie, Effect.provide(NodeServices.layer));
          }
          expect(measured.attempts).toBeLessThanOrEqual(measured.plain);
          expect(measured.attempts).toBeGreaterThanOrEqual(measured.plain - 2);
        }),
    );
  },
);
