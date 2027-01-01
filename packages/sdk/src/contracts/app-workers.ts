import { Config, Schema } from "effect";

export const defaultAppWorkerLimit = 64;
export const appWorkerLimit = Config.schema(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  "EXECUTOR_APP_WORKERS",
).pipe(Config.option);
export const defaultAppWorkerIdleSeconds = 300;
export const appWorkerIdleSeconds = Config.schema(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  "EXECUTOR_APP_WORKER_IDLE_SECONDS",
).pipe(Config.option);
