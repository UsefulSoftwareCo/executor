export const appRemovedMessage = "This app is being removed, so it is not deployed or run again.";

const firstNumber = (text: string) => Number(/\d+(?:\.\d+)?/u.exec(text)?.[0]);

export const noAnswerWithin = (what: string, ms: number) =>
  `${what} did not answer within ${ms} ms`;

export const describing = "describe()";

export const isUnansweredDescribe = (text: string) =>
  text === noAnswerWithin(describing, firstNumber(text));

const checkFirst = "Check what this deploy did before you deploy again.";

const unfinishedBuilds = {
  metadata: (seconds: number) =>
    `The build did not finish reading the app's dependency metadata within ${seconds} seconds.`,
  silence: (seconds: number) =>
    `The registry sent nothing for ${seconds} seconds while the build read the app's dependencies.`,
  install: (seconds: number) =>
    `The build's dependencies did not install within ${seconds} seconds.`,
  build: (seconds: number) =>
    `The build did not finish within ${seconds} seconds of reaching the builder.`,
  queue: (seconds: number) => `The build waited ${seconds} seconds for its turn and did not start.`,
};

export const unfinishedBuild = (at: keyof typeof unfinishedBuilds, seconds: number) =>
  `${unfinishedBuilds[at](seconds)} ${checkFirst}`;

export const isUnfinishedBuild = (text: string) =>
  Object.values(unfinishedBuilds).some(
    (cause) => text === `${cause(firstNumber(text))} ${checkFirst}`,
  );

export const unfinishedLoad = (limit: string, restarted: boolean) =>
  `The app host did not finish loading this build within ${limit}${restarted ? ", and Executor requested an app host restart" : ""}. The app's code may have run. ${checkFirst} Check the server's log, under the source "app host", for the last recorded step.`;

export const migratedWithoutAnswer = (reason: string, migrations: ReadonlyArray<string>) =>
  `${reason} The new version may be live: check which version the app runs before you deploy again. Its migrations had already changed the app's database: ${migrations.join(", ")}.`;

type AppliedMigrations = ReadonlyArray<readonly [id: number, name: string]>;

const named = (applied: AppliedMigrations) =>
  applied.map(([id, name]) => `${String(id).padStart(4, "0")}_${name}`).join(", ");

export const stoppedDeploy = (applied: AppliedMigrations) =>
  applied.length > 0
    ? `A deploy of this version stopped after running migrations. The version may be live: check which version the app runs before you deploy it again. Keep every applied migration in the source. Applied migrations include ${named(applied)}.`
    : "A deploy of this version stopped before it finished. The version may be live and its migrations may have run: check both before you deploy it again.";

export const setupHelpUnread =
  "Executor could not check the app's setup help, so the deploy did not finish.";

export const databaseAhead =
  "Migrations that a deploy ran on the app's database before it stopped, or null. The version it deployed may be live. If an older version is active, its source may lack them. The next deploy that goes live clears it.";

export const databaseAheadMessage = (applied: AppliedMigrations) =>
  `A deploy stopped after running migrations. The version it deployed may be live: check which version the app runs. If that is an older version, code written for the older schema may fail. Keep every applied migration in the source. Applied migrations include ${named(applied)}.`;
