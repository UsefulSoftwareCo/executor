import { WorkflowFailure } from "apps/contracts";
import { Effect, Schedule, Schema } from "effect";
import { AccountNotFound } from "../contracts/account.ts";
import { OAuthReconnectRequired } from "../contracts/oauth.ts";
import { AccountUseRefused, signInKept } from "./oauth.ts";

// external: Only these answers are certain: the sign-in has ended, the account is missing, its use or
// the app's is refused. Anything else may pass, such as storage or a service being down.
const certain = (error: unknown) =>
  (Schema.is(OAuthReconnectRequired)(error) && !signInKept(error)) ||
  Schema.is(AccountNotFound)(error) ||
  Schema.is(AccountUseRefused)(error);

export const certainFailures = Effect.mapError(<E>(error: E) =>
  certain(error) ? new WorkflowFailure({ reason: "credentials", retryable: false }) : error,
);

// external: A workflow engine ends a run whose body fails outside a step, and its finished steps are
// lost with it, so opening a run is tried again for about half a minute while it fails for a reason
// that may pass. The app's code has not started by then.
export const throughOutage = <A, R>(open: Effect.Effect<A, WorkflowFailure, R>) =>
  open.pipe(
    Effect.retry({
      while: (error) => error.retryable,
      schedule: Schedule.exponential("1 second"),
      times: 5,
    }),
  );
