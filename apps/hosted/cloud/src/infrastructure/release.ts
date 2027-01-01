import * as Cloudflare from "alchemy/Cloudflare";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Config, Effect, Option, Schema } from "effect";
import {
  keptReleasesSetting,
  releaseBinding,
  startBinding,
  versionBinding,
  WorkerNames,
  workerStartsSetting,
} from "../contracts/release.ts";

const namedFor = (worker: string, setting: string) =>
  Effect.gen(function* () {
    const names = yield* Config.String(setting).pipe(Config.option);
    if (Option.isNone(names)) return Option.none<string>();
    return Option.fromUndefinedOr(
      (yield* Schema.decodeUnknownEffect(WorkerNames)(names.value))[worker],
    );
  });

export const workerRelease = (worker: string) =>
  Effect.gen(function* () {
    const kept = yield* namedFor(worker, keptReleasesSetting);
    return Option.isSome(kept)
      ? kept.value
      : yield* Config.NonEmptyString("EXECUTOR_BUILD_VERSION");
  }).pipe(Effect.orDie);

export const workerStart = (worker: string) =>
  namedFor(worker, workerStartsSetting).pipe(Effect.orDie);

export const identityBindings = (worker: string) =>
  Effect.gen(function* () {
    if ((yield* AlchemyContext).dev) return {};
    const start = yield* workerStart(worker);
    return {
      [releaseBinding]: yield* workerRelease(worker),
      [versionBinding]: Cloudflare.Workers.VersionMetadata(),
      ...(Option.isSome(start) ? { [startBinding]: start.value } : {}),
    };
  });
