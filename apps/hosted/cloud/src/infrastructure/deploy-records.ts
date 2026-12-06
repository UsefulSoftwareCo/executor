import * as Cloudflare from "alchemy/Cloudflare";
import { retain } from "alchemy/RemovalPolicy";
import { Stage } from "alchemy/Stage";
import { Effect, Option } from "effect";
import { deployRecordsBucket } from "../contracts/deploy-bundles.ts";
import { testStage } from "./stage.ts";

export const DeployRecords = Effect.gen(function* () {
  const temporary = Option.isSome(yield* testStage.pipe(Effect.orDie));
  return yield* Cloudflare.R2.Bucket("DeployRecords", {
    name: deployRecordsBucket(yield* Stage),
    forceDestroy: temporary,
  }).pipe(retain(!temporary));
});
