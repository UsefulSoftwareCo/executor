import type {
  AppId,
  ComparedSources,
  Executor,
  OwnerId,
  SourceCommit,
  SourceFiles,
} from "@executor-js/sdk/core";
import { Cause, Duration, Effect, ErrorReporter, Fiber, Option, Result } from "effect";
import { compareCharacters, missingChanges, sameTexts } from "./unsaved-changes.ts";

type Apps = Pick<Executor["apps"], "compareSources">;
type Warning = { readonly code: string; readonly message: string };

type DeployedSource = {
  readonly app: AppId;
  readonly owner: OwnerId;
} & (
  | { readonly files: SourceFiles; readonly commit?: undefined }
  | { readonly commit: typeof SourceCommit.Type; readonly files?: undefined }
);

export const compareWait = Duration.seconds(2);

const listed = (paths: ReadonlyArray<string>) =>
  paths.length <= 5
    ? paths.join(", ")
    : `${paths.slice(0, 5).join(", ")} and ${paths.length - 5} more`;

const readCall = (
  input: DeployedSource,
  name: "apps.source" | "apps.versions",
  version?: string,
) => {
  const query = {
    ...(input.owner === "local" ? { owner: input.owner } : {}),
    ...(version === undefined ? {} : { version }),
  };
  return `${name}(${JSON.stringify({
    path: { app: input.app },
    ...(Object.keys(query).length === 0 ? {} : { query }),
  })})`;
};

const whyNot = {
  "too-large": "the sources are too large to compare",
  "no-room": "the server was too busy",
  unreadable: "an earlier source could not be read",
  "took-too-long": "reading the earlier sources took too long",
} as const;

type Reason = keyof typeof whyNot;
interface Judged {
  readonly warnings: ReadonlyArray<Warning>;
  readonly notCompared?: Reason;
}

const notCompared = (reason: Reason): Warning => ({
  code: "SourceNotCompared",
  message: `Executor could not check whether this version leaves out unsaved changes of the version it replaced: ${whyNot[reason]}. apps.versions lists the earlier versions, and apps.source reads one.`,
});

const judged =
  (input: DeployedSource) =>
  ({ running, sources }: ComparedSources): Judged => {
    if (sources === undefined) return { warnings: [] };
    const missing =
      running === undefined || sources.running === undefined
        ? []
        : missingChanges({ ...sources, running: sources.running, saved: sources.saved.files });
    const warnings: Array<Warning> = [];
    if (missing === undefined) warnings.push(notCompared("too-large"));
    else if (missing.length > 0 && running !== undefined)
      warnings.push({
        code: "RunningChangesLeftOut",
        message: `This version leaves out changes that were running but never saved, in ${listed(missing)}. If that was not meant, read them with ${readCall(input, "apps.source", running.id)}, add them to these files and deploy again.`,
      });
    if (input.files !== undefined && !sameTexts(input.files, sources.saved.files)) {
      const { commit } = sources.saved;
      const expected =
        commit === undefined
          ? "expected: the commit appManagement.source answers"
          : `expected: "${commit}"`;
      warnings.push({
        code: "SourceNotSaved",
        message: `These files run now but are not saved: appManagement.source still answers the older ones. Save the complete files with appManagement.commit({ path: { app: "${input.app}" }, body: { ${expected}, message, files } }). Earlier versions stay readable, also ones never saved: ${readCall(input, "apps.versions")} lists them, and apps.source with a version's id reads one.`,
      });
    }
    return { warnings, ...(missing === undefined ? { notCompared: "too-large" } : {}) };
  };

const unjudged = (reason: Reason): Judged => ({
  warnings: [notCompared(reason)],
  notCompared: reason,
});

const reportedAsUnreadable = Effect.catchCause((cause: Cause.Cause<never>) =>
  Effect.as(
    Cause.hasDies(cause) ? ErrorReporter.report(cause) : Effect.void,
    unjudged("unreadable"),
  ),
);

const lookup = (apps: Apps, input: DeployedSource): Effect.Effect<Effect.Effect<Judged>> =>
  apps.compareSources({ ...input, characters: compareCharacters }, judged(input)).pipe(
    Effect.map(Effect.map(Result.getOrElse(unjudged))),
    Effect.timeoutOption(compareWait),
    Effect.map(Option.getOrElse(() => Effect.succeed(unjudged("took-too-long")))),
    Effect.catchCause((cause) => Effect.succeed(reportedAsUnreadable(Effect.failCause(cause)))),
  );

export const withSourceWarnings = <
  A extends {
    readonly version: { readonly id: string };
    readonly warnings?: ReadonlyArray<Warning>;
  },
  E,
  R,
>(
  apps: Apps,
  input: DeployedSource,
  deploy: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const compare = yield* lookup(apps, input);
    const comparing = yield* Effect.forkChild(reportedAsUnreadable(compare), {
      startImmediately: true,
    });
    const { deployed, answer } = yield* Effect.gen(function* () {
      const deployed = yield* deploy;
      const answer = yield* Effect.timeoutOrElse(Fiber.join(comparing), {
        duration: compareWait,
        orElse: () => Effect.succeed(unjudged("took-too-long")),
      });
      return { deployed, answer };
    }).pipe(Effect.ensuring(Fiber.interrupt(comparing)));
    const { warnings } = answer;
    yield* Effect.annotateCurrentSpan({
      "executor.deploy.source_warnings": warnings.map(({ code }) => code).join(","),
      ...(answer.notCompared === undefined
        ? {}
        : { "executor.deploy.source_not_compared": answer.notCompared }),
    });
    return warnings.length === 0
      ? deployed
      : { ...deployed, warnings: [...warnings, ...(deployed.warnings ?? [])] };
  });
