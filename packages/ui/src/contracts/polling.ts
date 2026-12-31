import { Clock, Duration, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import type { ScheduleSettings, WebhookSubscription, WorkflowRun } from "@executor-js/sdk";

// external: Chrome closes an HTTP/3 connection after about 29 seconds of quiet and does not resend a
// request that meets the close, so an idle page reads again before then.
const reconcileInterval: Duration.Input = "25 seconds";
const activeInterval: Duration.Input = "5 seconds";

export const millisToNextRead = (now: number, interval: Duration.Input = reconcileInterval) => {
  const every = Duration.toMillis(Duration.fromInputUnsafe(interval));
  return every - (now % every);
};

const sleepToNextRead = (interval: Duration.Input) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.sleep(Duration.millis(millisToNextRead(now, interval)));
  });

export interface PollingOptions<A> {
  readonly idle?: Duration.Input;
  readonly active?: (value: A) => boolean;
}
export const steadyPolling: PollingOptions<unknown> = { idle: activeInterval };

export const pollingQuery = <A>(
  source: Atom.Atom<A>,
  { idle = reconcileInterval, active }: PollingOptions<A> = {},
): Atom.Atom<A> =>
  Atom.readable(
    (get) => {
      const value = get(source);
      if (typeof window === "undefined") return value;
      const interval = active?.(value) ? activeInterval : idle;
      get.addFinalizer(
        Effect.runCallback(
          Effect.forever(
            sleepToNextRead(interval).pipe(
              Effect.andThen(() =>
                Effect.sync(() => {
                  if (document.visibilityState === "visible") get.refresh(source);
                }),
              ),
            ),
          ),
        ),
      );
      return value;
    },
    (refresh) => refresh(source),
  );

export const whileLoaded =
  <A>(pending: (value: A) => boolean) =>
  <E>(result: AsyncResult.AsyncResult<A, E>) =>
    AsyncResult.isSuccess(result) && pending(result.value);

type Statuses<A extends { readonly status: string }> = ReadonlyArray<A["status"]>;
const withStatus =
  <A extends { readonly status: string }>(statuses: Statuses<A>) =>
  (rows: ReadonlyArray<A>) =>
    rows.some(({ status }) => statuses.includes(status));

export const unsettledWebhooks = whileLoaded(
  withStatus<WebhookSubscription>(["pending", "stopping"]),
);
export const unsettledRuns = whileLoaded((page: { readonly items: ReadonlyArray<WorkflowRun> }) =>
  withStatus<WorkflowRun>(["queued", "running", "waitingForPause"])(page.items),
);
export const runningSchedules = whileLoaded((rows: ReadonlyArray<ScheduleSettings>) =>
  rows.some(({ activeRun }) => activeRun !== null),
);
