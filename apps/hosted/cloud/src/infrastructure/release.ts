import * as Cloudflare from "alchemy/Cloudflare";
import { AlchemyContext } from "alchemy/AlchemyContext";
import { Config, Effect, Option, Schema } from "effect";
import {
  keptReleasesSetting,
  releaseBinding,
  versionBinding,
  WorkerReleases,
} from "../contracts/release.ts";

export const workerRelease = (worker: string) =>
  Effect.gen(function* () {
    const kept = yield* Config.String(keptReleasesSetting).pipe(Config.option);
    if (Option.isSome(kept)) {
      const releases = yield* Schema.decodeUnknownEffect(WorkerReleases)(kept.value);
      const release = releases[worker];
      if (release !== undefined) return release;
    }
    return yield* Config.NonEmptyString("EXECUTOR_BUILD_VERSION");
  }).pipe(Effect.orDie);

export const identityBindings = (worker: string) =>
  Effect.gen(function* () {
    if ((yield* AlchemyContext).dev) return {};
    return {
      [releaseBinding]: yield* workerRelease(worker),
      [versionBinding]: Cloudflare.Workers.VersionMetadata(),
    };
  });
