# Background work: workflows, scheduled jobs, going idle

Background work is Effect's own: `Workflow` and `Activity` from
`effect/workflow`, `ClusterCron` from `effect/cluster`. Executor runs it on the
app's database, so it survives the app being stopped, a deploy and a rollback.

## Going idle

Executor stops the app when no request is open and no background work is due.
It wakes the app again when a sleep ends, a scheduled slot comes, or a request
arrives. Nothing in memory is kept across that: no forked fibers, no timers,
no caches in variables. `Effect.sleep` in a request is fine; in background
work use `DurableClock.sleep`.

## Workflows

A workflow is a durable run of a body. **The body runs again from the top on
every wake** and replays what it did: each `Activity`'s result is stored the
first time and handed back after. So anything with a side effect, and any read
of the clock or of randomness, goes in an activity.

<!-- sample: samples/workflow.ts#workflow -->

```ts
import { Session } from "apps";
import { Clock, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";

export const Digest = Workflow.make("Digest", {
  payload: { userId: Schema.String, week: Schema.String },
  success: Schema.String,
  idempotencyKey: ({ userId, week }) => `${userId}:${week}`,
  // Each run is recorded as this member's: the payload's userId names them.
}).annotate(Session.RunsFor, "userId");

export const DigestLive = Digest.toLayer(({ userId, week }) =>
  Effect.gen(function* () {
    // A side effect, or a read of the clock, goes in an activity: its result is stored, and on
    // the next wake the body runs again from the top and gets the stored result back.
    const startedAt = yield* Activity.make({
      name: "started-at",
      success: Schema.Finite,
      execute: Clock.currentTimeMillis,
    });
    const count = yield* Activity.make({
      name: "gather",
      success: Schema.Finite,
      execute: Effect.succeed(42),
    });
    // A durable sleep: the app may be stopped while it waits; nothing in memory survives it.
    yield* DurableClock.sleep({ name: "wait-a-day", duration: "1 day" });
    // A failing activity fails the run; retry the ones that are safe to run again.
    yield* Activity.make({
      name: "send",
      execute: Effect.log(`digest for ${userId} (${week}): ${count} items since ${startedAt}`),
    }).pipe(Activity.retry({ times: 3 }));
    return `sent ${week}`;
  }),
);
```

<!-- /sample -->

Not like this:

<!-- sample: samples/workflow.ts#workflow-wrong -->

```ts
export const Wrong = Workflow.make("Wrong", {
  payload: { userId: Schema.String },
  idempotencyKey: ({ userId }) => userId,
});

export const WrongLive = Wrong.toLayer(() =>
  Effect.gen(function* () {
    // Wrong: read outside an activity, so each wake reads a different time,
    // and the body's later steps no longer match what it did before.
    const startedAt = yield* Clock.currentTimeMillis;
    yield* DurableClock.sleep({ name: "wait", duration: "1 hour" });
    yield* Effect.log(`started at ${startedAt}`);
  }),
);
```

<!-- /sample -->

Start one with `Digest.execute(payload)` (waits for the result) or
`Digest.execute(payload, { discard: true })` (starts it and returns). The
`idempotencyKey` names the run: executing the same key again returns the same
run.

**Failures.** Give an activity an `error` schema, and `Workflow.make` one too:
a failure the schema covers is stored as the activity's outcome, can be caught
in the body, and ends the run with that error, message and fields intact. A
failure with no schema is a defect. `Activity.retry({ times })` runs a failing
activity again at once, with no pause. For a pause, run the same activity again
with `Activity.CurrentAttempt` set, which is how `Activity.retry` works, and
sleep on the durable clock in between. In the app's runs this shows as one step
with its attempts and the last attempt's real error:

<!-- sample: samples/backoff.ts#backoff -->

```ts
export const Announce = Workflow.make("Announce", {
  payload: { text: Schema.String },
  // The run's failure, stored with the run: an agent reading it sees the real error.
  error: SlackRefused,
  idempotencyKey: ({ text }) => text,
});

// One activity, run up to `times` times with a growing durable pause between attempts. Each
// attempt is stored under the activity's name and its attempt number (Activity.CurrentAttempt),
// which is how Activity.retry itself works; this adds the pause it has not.
const withBackoff = <A, E, R>(activity: Effect.Effect<A, E, R>, name: string, times: number) => {
  const attempt = (
    n: number,
  ): Effect.Effect<A, E, R | WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance> =>
    activity.pipe(
      Effect.provideService(Activity.CurrentAttempt, n),
      Effect.catch((error) =>
        n >= times
          ? Effect.fail(error)
          : DurableClock.sleep({
              name: `${name}-pause-${n}`,
              duration: Duration.seconds(30 * 2 ** (n - 1)),
            }).pipe(Effect.andThen(attempt(n + 1))),
      ),
    );
  return attempt(1);
};

export const AnnounceLive = Announce.toLayer(({ text }) =>
  withBackoff(
    // `error` makes a failure an outcome the engine stores and the workflow can catch;
    // without it a failure is a defect.
    Activity.make({ name: "post", error: SlackRefused, execute: postToSlack(text) }),
    "post",
    5,
  ),
);
```

<!-- /sample -->

A run
that ends, succeeded or failed, is kept 30 days and then removed.

Code that changed while a run was asleep: a run is matched to the workflow by
name. If a deploy removes a workflow that has runs waiting, they wait, untouched,
until a version that has it again is deployed.

A workflow whose body changed wakes in the new code, and its activities are
matched by name: one with a stored result is replayed, one without runs,
wherever it now stands. Measured on 27 November 2026, a run asleep across a
deploy:

| The new body                                     | The waking run                                               |
| ------------------------------------------------ | ------------------------------------------------------------ |
| adds an activity after the point the run reached | runs it, and carries on                                      |
| adds an activity before that point               | runs it once on waking, then carries on                      |
| renames an activity the run has passed           | **runs it again** under the new name: its work is done twice |
| reorders activities the run has passed           | replays both; nothing repeats                                |
| makes the sleep the run is in longer             | wakes when the old sleep ends                                |
| makes the sleep the run is in shorter            | does not wake early                                          |

So never rename an activity a sleeping run may have passed; add activities
anywhere, but one added before the point also runs in old runs, so it must be
fit for them. A sleep's new length doesn't bring old runs' wakes forward; to
change when they wake, cancel them and start them again. A run that repeated work still ends
`completed`, so make each activity's side effect safe to repeat.

An account a run reads later is whichever is linked then: a member who links
another account meanwhile changes it. A run that must stay on the account it
started with declares the slot with `Provider.many`, puts that account's `id` in
its payload, and finds it again in `accounts.user.<name>.of(userId)` by that id.

## A long computation

Work that computes for a long time without waiting on anything meets a
different wall on each host:

- **Executor Cloud** stops a call that computes for about 30 seconds without
  yielding, and replaces the app's copy. The caller gets "The platform stopped
  the app's code …" and should not repeat the call as it is; what the code had
  not stored is lost.
- **A self-hosted Executor** does not stop it at all: the loop holds the whole
  instance (every app, the dashboard, other apps' jobs) until it returns.
- **On Executor Cloud, a tool's call computes for at most a second or two.**
  About five to six seconds of CPU within a few seconds makes Cloudflare hand
  the app's object to a new instance. That happens at normal speed, in a warm
  copy, in an app that has run for minutes. When it does, a call in flight is
  lost about half the time: its answer doesn't arrive, or it's cut (measured 27
  November 2026). The first long computation in a fresh copy can also take 7
  to 15 times longer than later ones, so it gets there sooner. Local and
  self-hosted Executors aren't affected.

  When that happens to a call, what its caller sees depends on the tool:
  a read-only tool's call is sent again, once. Any other call
  is told the app ran it and answered, but the answer was not delivered, so
  it may have run in full. Its record reads `undelivered`, with the app's
  status. Don't repeat such a call blindly: check what it did first.

- **No host's CPU limit protects you:** the CPU limit Executor passes for each
  call did not stop a loop on self-host, and on Cloud what stopped it, after
  about 34 seconds, was the platform resetting the app's object, not that
  limit.

So work in steps. Split the work into small batches, each an activity of a
workflow, with a durable pause between them. A step cut part-way is run again
from its start at the app's next wake, so keep steps short and safe to
repeat. A wake keeps taking
due batches for up to 10 seconds and then answers; a later wake takes the
rest. So no single call computes for long, and a copy that is stopped resumes
at the batch it had not finished:

<!-- sample: samples/long-work.ts#long-work -->

```ts
import { Duration, Effect, Schema } from "effect";
import { Activity, DurableClock, Workflow } from "effect/workflow";

declare const scoreBatch: (batch: number) => Effect.Effect<void>;

export const Rescore = Workflow.make("Rescore", {
  payload: { batches: Schema.Finite },
  idempotencyKey: ({ batches }) => `rescore-${batches}`,
});

// Each batch is one activity of a few seconds' work at most, stored when it ends. The durable
// pause after it lets the host's wake answer; a later wake runs the next batch, so no single
// call computes for long, and a stopped copy resumes at the next batch.
export const RescoreLive = Rescore.toLayer(({ batches }) =>
  Effect.forEach(
    Array.from({ length: batches }, (_, i) => i),
    (i) =>
      Activity.make({ name: `batch-${i}`, execute: scoreBatch(i) }).pipe(
        Effect.andThen(DurableClock.sleep({ name: `after-${i}`, duration: Duration.seconds(1) })),
      ),
    { discard: true },
  ),
);

// A tool starts the run and answers at once: `discard: true` does not wait for it to end.
export const startRescore = Rescore.execute({ batches: 40 }, { discard: true });
```

<!-- /sample -->

## Sleeping until a time

`DurableClock.sleep` takes a duration, not a time. Work out the duration in an
activity, so a replay sleeps until the same moment:

<!-- sample: samples/sleep-until.ts#sleep-until -->

```ts
const day = Duration.toMillis(Duration.days(1));
const at17 = Duration.toMillis(Duration.hours(17));

export const RemindLive = Remind.toLayer(({ userId }) =>
  Effect.gen(function* () {
    // DurableClock.sleep takes a duration. Work out how long until 17:00 UTC in an activity, so
    // the answer is stored and a replay sleeps until the same moment.
    const wait = yield* Activity.make({
      name: "until-17",
      success: Schema.Finite,
      execute: Effect.map(Clock.currentTimeMillis, (now) => {
        const next = Math.floor((now - at17) / day) * day + day + at17;
        return next - now;
      }),
    });
    // The wake lands a few milliseconds after the moment, never before it.
    yield* DurableClock.sleep({ name: "wait-until-17", duration: Duration.millis(wait) });
    yield* Activity.make({ name: "remind", execute: Effect.log(`reminding ${userId}`) });
  }),
);
```

<!-- /sample -->

For a time in a member's own zone (5pm in Tokyo), work out the wait in the
same activity with the zone. `Intl.DateTimeFormat` with `timeZone` gives the
local wall-clock time, so you can find the next moment it reads 17:00. Decide
in the code what happens when that time has already passed today: run at once,
or wait for tomorrow's. The activity stores whichever you chose, so a replay
keeps it.

## Following a run from a tool

A tool can start a run and answer at once (`execute(…, { discard: true })`),
then report on it (`poll`) and cancel it (`interrupt`). Find the run again from
its whole payload with `executionId`: it hashes every field, not only the
idempotency key. A cancel takes effect on the runner's next pass, so it can
only answer that it was asked for.

<!-- sample: samples/runs.ts#runs -->

```ts
const Input = Schema.Struct({ since: Schema.String });
const State = Schema.Literals(["running", "completed", "failed", "cancelling", "not started"]);

export const BackfillTools = Toolkit.make(
  Tool.make("start_backfill", {
    parameters: Input,
    success: Schema.Struct({ state: State }),
    failure: Session.NoSession,
    dependencies: [WorkflowEngine.WorkflowEngine],
  }),
  Tool.make("backfill_status", {
    parameters: Input,
    success: Schema.Struct({ state: State, imported: Schema.optionalKey(Schema.Finite) }),
    failure: Session.NoSession,
    dependencies: [WorkflowEngine.WorkflowEngine],
  }).annotate(Tool.Readonly, true),
  Tool.make("cancel_backfill", {
    parameters: Input,
    success: Schema.Struct({ state: State }),
    failure: Session.NoSession,
    dependencies: [WorkflowEngine.WorkflowEngine],
  }),
);

// A run is found again from its whole payload: executionId hashes all of it, not only the key.
const runOf = (since: string) =>
  Effect.flatMap(Session.current, ({ user }) => Backfill.executionId({ userId: user.id, since }));

export const BackfillToolsLive = BackfillTools.toLayer({
  start_backfill: ({ since }) =>
    Effect.gen(function* () {
      const { user } = yield* Session.current;
      // discard: start it and answer at once; the run goes on after this call.
      yield* Backfill.execute({ userId: user.id, since }, { discard: true });
      return { state: "running" as const };
    }),
  backfill_status: ({ since }) =>
    Effect.gen(function* () {
      const result = yield* Backfill.poll(yield* runOf(since));
      if (Option.isNone(result)) return { state: "not started" as const };
      if (result.value._tag === "Suspended") return { state: "running" as const };
      return Exit.isSuccess(result.value.exit)
        ? { state: "completed" as const, imported: result.value.exit.value }
        : { state: "failed" as const };
    }),
  cancel_backfill: ({ since }) =>
    Effect.gen(function* () {
      // The interrupt takes effect on the runner's next pass, so all a cancel can say is that it
      // was asked for.
      yield* Backfill.interrupt(yield* runOf(since));
      return { state: "cancelling" as const };
    }),
});
```

<!-- /sample -->

Executor's own run tools already list an app's runs with each step and its
attempts, cancel a run and run one again, for an agent or a person. Running one
again starts it over from the beginning with its first payload, so an
activity that already had its effect (a message posted) has it again unless
it is safe to repeat: give what it sends an idempotency key the service
honours, made from what the run is for (a weekly digest's week and channel,
say). An app
keeps its own record only for what those do not give: a run's progress in the
app's own terms (pages imported so far), or a list of a member's runs that a
tool returns. The organization's
owners and admins see every run of the app; a member sees the runs their own
calls started, so a run a job starts for each member is not in that member's
list.

## Scheduled jobs

<!-- sample: samples/jobs.ts#job -->

```ts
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
```

<!-- /sample -->

On Executor Cloud each app has a budget of 600 wakes an hour for background
work (a job's slot, a workflow's sleep ending, a retry's pause); after that,
wakes are spaced to one a minute until the hour is over. So a job every
second runs every second for its first 600 wakes of the hour, then once a
minute. The deploy answers `WakesOverLimit` when a job's slots would pass the
budget. While wakes come under two seconds apart, the app's copy is never
closed, and it's billed for every second it's open.

Provide both to the app's Layer (`Layer.mergeAll(..., DigestLive, WeeklyDigest)`).

- **Overlap.** By default a run that outlasts its interval can overlap the
  next one. That happens more easily here than on a long-running server,
  because every wake from idle is a fresh start of the scheduler. A job that
  must run one at a time sets `calculateNextRunFromPrevious: true`: runs then
  never overlap, and missed slots are caught up in order.
- **A failing job is delivered again** until its slot is a day old, with
  Effect's backoff (500 ms growing to every 10 s). Keep the job's own body
  small and hand the real work to a workflow per unit.
- A job or workflow mounted behind a setting (`Layer.unwrap` over
  `settings.MODE`) is listed as the app runs: at deploy Executor sees the
  default's, and once the app starts with its real settings it lists what
  actually started.
- A setting read while the app's Layer is built (`Layer.unwrap` over
  `settings.TOPIC`, a value passed into `ClusterCron.make`) is fixed until the
  app next starts. A setting read inside the job's `execute` reads the value
  set now. Changing a setting restarts the app, which builds the Layer again,
  so both see the new value from then on.
- A completed run is kept a day, then removed.
- A manager can run a job at once, from the app's Runs page or with
  `POST /api/organizations/<org>/apps/<app>/jobs/<name>/run`. It runs as one
  slot would, its schedule is unchanged, and a job set never to overlap waits
  for a run in progress to end.
- There is no caller in background work: `Session.current` fails. Put the
  user's id in the workflow's payload, and name that field with
  `.annotate(Session.RunsFor, "userId")` (`Session` from `apps`), as `Digest`
  does above: each run is then recorded as that member's (`forUser` in
  `appRuns.list` and `appRuns.get`, which a manager can filter by), apart from
  who called. A run started inside another run is recorded for that run's
  member, and one started in an account hook for the hook account's member,
  with nothing written. It only labels the record: `Session.current` still
  fails in the run, and an account's `.mine` still has no caller. A payload
  whose field is empty records no member, and the run still runs.
