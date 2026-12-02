import { pushedAtOf } from "./forge-github-env.ts";

export const attemptClockVariable = "GATE_CLOCK";

export type AttemptClock = {
  readonly attempt: number;
  readonly startedAt: string;
  readonly from: "push" | "re-run";
};

export const attemptClockOf = (input: {
  readonly attempt: number;
  readonly pushedAt: string | undefined;
  readonly attemptStartedAt: string | undefined;
}): AttemptClock | undefined =>
  input.attempt <= 1
    ? input.pushedAt === undefined
      ? undefined
      : { attempt: input.attempt, startedAt: input.pushedAt, from: "push" }
    : input.attemptStartedAt === undefined
      ? undefined
      : { attempt: input.attempt, startedAt: input.attemptStartedAt, from: "re-run" };

export const attemptOf = (env: NodeJS.ProcessEnv) => Number(env.GITHUB_RUN_ATTEMPT ?? "1");

export const handedClockOf = (env: NodeJS.ProcessEnv): AttemptClock | undefined => {
  const text = env[attemptClockVariable];
  if (text === undefined || text === "") return undefined;
  const clock = JSON.parse(text) as AttemptClock;
  return clock.attempt === attemptOf(env) ? clock : undefined;
};

export const attemptStartedAtOf = async (env: NodeJS.ProcessEnv): Promise<string> => {
  const url = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT}`;
  const response = await fetch(url, {
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "user-agent": "executor-gate",
    },
  });
  if (!response.ok)
    throw new Error(
      `GitHub answered ${response.status} for this run attempt (${url}), so this attempt's start, which its verdict's clock starts from, is unknown`,
    );
  const { run_started_at: started } = (await response.json()) as { run_started_at?: string };
  if (started === undefined)
    throw new Error(`GitHub's answer for this run attempt (${url}) has no run_started_at`);
  return started;
};

export const attemptClock = async (
  env: NodeJS.ProcessEnv = process.env,
  startedAtOf: (env: NodeJS.ProcessEnv) => Promise<string> = attemptStartedAtOf,
  pushedAt: (env: NodeJS.ProcessEnv) => string | undefined = pushedAtOf,
): Promise<AttemptClock | undefined> => {
  const handed = handedClockOf(env);
  if (handed !== undefined) return handed;
  const attempt = attemptOf(env);
  return attemptClockOf({
    attempt,
    pushedAt: pushedAt(env),
    attemptStartedAt: attempt > 1 ? await startedAtOf(env) : undefined,
  });
};

export const clockEndsAtMs = (clock: AttemptClock | undefined, endsByMs: number) =>
  clock === undefined ? undefined : Date.parse(clock.startedAt) + endsByMs;

export const clockWords = (clock: AttemptClock) =>
  clock.from === "push"
    ? `the push at ${clock.startedAt}`
    : `the start of re-run attempt ${clock.attempt} at ${clock.startedAt}`;

export const clockStartOf = (timeline: {
  readonly clock?: { readonly startedAt: string };
  readonly pushedAt?: string;
  readonly runCreatedAt: string;
}) => timeline.clock?.startedAt ?? timeline.pushedAt ?? timeline.runCreatedAt;
