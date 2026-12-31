import { Config, Effect, Option } from "effect";

// external: GitHub names what started the run. "Run workflow" and `gh workflow run` are "workflow_dispatch"; a push is "push".
const byHand = "workflow_dispatch";

export const startedByHand = Effect.gen(function* () {
  const event = yield* Config.String("GITHUB_EVENT_NAME").pipe(Config.option);
  if (!Option.contains(event, byHand)) return null;
  const run = yield* Config.NonEmptyString("GITHUB_RUN_ID");
  return `${run}.${yield* Config.NonEmptyString("GITHUB_RUN_ATTEMPT")}`;
}).pipe(Effect.orDie);
