/**
 * A fixture: which scheduled job runs depends on a setting. What Executor lists for the app must
 * follow the app as it runs, not the default the deploy saw.
 */
import { Settings } from "apps";
import { Cron, Effect, Layer } from "effect";
import { ClusterCron } from "effect/cluster";

const job = (name: string) =>
  ClusterCron.make({
    name,
    cron: Cron.parseUnsafe("0 0 * * * *", "UTC"),
    execute: Effect.log(`${name} ran`),
  });

export const settings = Settings.declare({ MODE: Settings.text("Mode", { default: "a" }) });

export const app = Layer.unwrap(
  Effect.map(settings.MODE, (mode) => (mode === "a" ? job("job-a") : job("job-b"))),
);
