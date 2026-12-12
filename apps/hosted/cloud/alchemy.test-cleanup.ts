import * as Alchemy from "alchemy";
import * as Cloudflare from "alchemy/Cloudflare";
import * as Command from "alchemy/Command";
import * as Axiom from "alchemy/Axiom";
import * as Planetscale from "alchemy/Planetscale";
import * as Neon from "alchemy/Neon";
import { Effect, Layer, Schema } from "effect";
import { Stage } from "alchemy/Stage";
import { TestStageSlug } from "./src/contracts/test-stage-lifetime.ts";
import { forkDeploymentScope } from "./src/infrastructure/fork-config.ts";
import { stackState } from "./src/infrastructure/state.ts";
import { ExecutorShHostnameProvider } from "./src/infrastructure/executor-sh.ts";
import {
  TestStageBuildCleanup,
  TestStageBucketCleanup,
  TestStageDomainCleanup,
} from "./src/infrastructure/test-stage-cleanup-providers.ts";

const cleanupState = Layer.unwrap(
  Effect.gen(function* () {
    const stage = yield* Stage;
    if (!stage.startsWith("test-"))
      return yield* Effect.die(new Error("Cleanup is restricted to test stages."));
    yield* Schema.decodeUnknownEffect(TestStageSlug)(stage.slice(5)).pipe(Effect.orDie);
    yield* forkDeploymentScope.pipe(Effect.orDie);
    return stackState;
  }),
);
export default Alchemy.Stack(
  "executor-next-hosted",
  {
    providers: Layer.mergeAll(
      Cloudflare.providers(),
      Command.providers(),
      TestStageBuildCleanup(),
      TestStageBucketCleanup(),
      Axiom.providers(),
      Planetscale.providers(),
      Neon.providers(),
      TestStageDomainCleanup().pipe(Layer.provide(cleanupState)),
      ExecutorShHostnameProvider(),
    ),
    state: cleanupState,
  },
  Effect.succeed({}),
);
