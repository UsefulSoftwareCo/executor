import { Clock, Console, Duration, Effect, FileSystem, Path, Schema } from "effect";
import { hideSignIns } from "./hidden.ts";

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Patience {
  readonly minutes: number;
  readonly noWaitAfter: number;
  readonly keep: (spent: number) => Effect.Effect<void>;
  spent: number;
  until: number;
}

export const patience = (minutes: number): Patience => ({
  minutes,
  noWaitAfter: Number.POSITIVE_INFINITY,
  keep: () => Effect.void,
  spent: 0,
  until: 0,
});

export const publishWaitMinutes = 10;
export const lastWaitMinutes = 30;

const Kept = Schema.fromJsonString(
  Schema.Struct({ startedAt: Schema.Number, spent: Schema.Number }),
);

export const jobPatience = (minutes: number, directory: string | undefined) =>
  Effect.gen(function* () {
    if (directory === undefined || directory === "") return patience(minutes);
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(directory, "github-limit-wait.json");
    const now = yield* Clock.currentTimeMillis;
    const kept = yield* fs.readFileString(file).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Kept)),
      Effect.orElseSucceed(() => ({ startedAt: now, spent: 0 })),
    );
    const keep = (spent: number) =>
      fs
        .writeFileString(file, Schema.encodeSync(Kept)({ startedAt: kept.startedAt, spent }))
        .pipe(Effect.ignore);
    yield* keep(kept.spent);
    return {
      minutes,
      noWaitAfter: kept.startedAt + Duration.toMillis(Duration.minutes(lastWaitMinutes)),
      keep,
      spent: kept.spent,
      until: 0,
    } satisfies Patience;
  });

const limited = /rate limit|HTTP 429|returned error: 429/iu;
const interrupted =
  /HTTP 5\d\d|returned error: 5\d\d|could not resolve host|connection (?:reset|refused|timed out)|early EOF|hung up unexpectedly|ECONNRESET|ETIMEDOUT|timeout awaiting|TLS handshake timeout|502 Bad Gateway|503 Service|504 Gateway|i\/o timeout|unexpected EOF/iu;
const interruptedTries = 4;

const answerOf = (result: CommandResult) =>
  hideSignIns(result.stderr.trim() || result.stdout.trim().split("\n").slice(-5).join("\n"));

export const isLimited = (result: CommandResult) =>
  result.code !== 0 && limited.test(answerOf(result));

const waitForLimit = (patience: Patience) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (now >= patience.noWaitAfter) return undefined;
    if (patience.until > now) return Duration.millis(patience.until - now);
    if (patience.spent >= patience.minutes) return undefined;
    patience.spent += 1;
    patience.until = now + Duration.toMillis(Duration.minutes(1));
    yield* patience.keep(patience.spent);
    return Duration.minutes(1);
  });

export const patiently = <E, R, E2 = never, R2 = never>(
  what: string,
  run: Effect.Effect<CommandResult, E, R>,
  options: {
    readonly patience: Patience;
    readonly onRetry?: (line: string) => void;
    readonly beforeRetry?: Effect.Effect<void, E2, R2>;
  },
) =>
  Effect.gen(function* () {
    const { patience, onRetry, beforeRetry } = options;
    let interruptions = 0;
    for (;;) {
      const result = yield* run;
      if (result.code === 0) return result;
      const answer = answerOf(result);
      let wait: Duration.Duration | undefined;
      if (limited.test(answer)) wait = yield* waitForLimit(patience);
      else if (interrupted.test(answer)) {
        interruptions += 1;
        if (
          interruptions < interruptedTries &&
          (yield* Clock.currentTimeMillis) < patience.noWaitAfter
        )
          wait = Duration.seconds(2 ** interruptions);
      }
      if (wait === undefined) return result;
      const line = `${hideSignIns(what)} failed transiently (${answer.split("\n").at(-1)?.slice(0, 160)}); trying again in ${Math.ceil(Duration.toSeconds(wait))} s`;
      onRetry?.(line);
      yield* Console.log(`retry   ${line}`);
      yield* Effect.sleep(wait);
      if (beforeRetry !== undefined) yield* beforeRetry;
    }
  });

export const limitReset = <E, R>(ask: Effect.Effect<CommandResult, E, R>) =>
  ask.pipe(
    Effect.timeout("20 seconds"),
    Effect.map((result) => {
      const seconds = Number(result.stdout.trim());
      return result.code === 0 && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
    }),
    Effect.orElseSucceed(() => undefined),
  );

export const limitResetQuery = [
  "api",
  "rate_limit",
  "--jq",
  ".resources.core | select(.remaining == 0) | .reset",
] as const;

export const rerunFailedJobs =
  "re-run this run's failed jobs: they continue where it stopped. Only a stable release that had not begun publishing needs a new Release run instead";

export const stoppedByLimit = (
  step: string,
  { spent }: Patience,
  resetsAt: string | undefined,
  next: string,
) =>
  `GitHub's rate limit stopped ${step}, after ${spent} min of waiting for it in this job. ${
    resetsAt === undefined
      ? "GitHub does not say when it resets; that takes an hour at most"
      : `It resets at ${resetsAt}`
  }. Then ${next}`;
