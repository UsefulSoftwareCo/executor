import { Effect } from "effect";
import { recordDatabaseConnections } from "./database-connections.ts";
import { startDeployment } from "./deployment.ts";
import { runSuite } from "./suite.ts";

export const runDeployedSuite = (input: {
  readonly database: "neon" | "planetscale";
  readonly name: string;
  readonly workers: number;
  readonly noEvict: boolean;
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const environment = yield* startDeployment({
        database: input.database,
        noEvict: input.noEvict,
      });
      return yield* runSuite({
        target: "cloud",
        name: input.name,
        workers: input.workers,
        attachment: environment,
      }).pipe(Effect.ensuring(recordDatabaseConnections(environment)));
    }),
  );
