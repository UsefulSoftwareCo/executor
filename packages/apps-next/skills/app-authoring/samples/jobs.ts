// #region job
import { Cron, DateTime, Effect } from "effect";
import { ClusterCron } from "effect/cluster";
import { Digest } from "./workflow.ts";

export const WeeklyDigest = ClusterCron.make({
  name: "weekly-digest",
  cron: Cron.parseUnsafe("0 0 9 * * 5", "UTC"),
  // A failure is delivered again until the slot is a day old, so the job does little itself:
  // it starts one workflow per unit of work, whose steps retry on their own.
  execute: Effect.gen(function* () {
    const slot = yield* ClusterCron.CurrentScheduledTime;
    const week = DateTime.formatIso(slot).slice(0, 10);
    for (const userId of ["u1", "u2"]) {
      yield* Digest.execute({ userId, week }, { discard: true });
    }
  }).pipe(Effect.orDie),
});
// #endregion job
