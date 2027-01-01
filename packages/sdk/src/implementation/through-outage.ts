import type { WorkflowFailure } from "apps/contracts";
import { Effect, Schedule } from "effect";

// external: A workflow engine ends a run whose body fails outside a step, and its finished steps are
// lost with it, so a run is opened again for about half a minute while that fails for a passing reason.
export const throughOutage = <A, R>(open: Effect.Effect<A, WorkflowFailure, R>) =>
  open.pipe(
    Effect.retry({
      while: (error) => error.retryable,
      schedule: Schedule.exponential("1 second"),
      times: 5,
    }),
  );
