import type {
  AppId,
  ComparedSources,
  Executor,
  OwnerId,
  SourceCommit,
  SourceFiles,
} from "@executor-js/sdk/core";
import { Duration, Effect, Fiber, Option } from "effect";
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

const notCompared: Warning = {
  code: "SourceNotCompared",
  message:
    "Executor could not check whether this version leaves out unsaved changes of the version it replaced. apps.versions lists the earlier versions, and apps.source reads one.",
};

interface Compared {
  readonly replaced: string | undefined;
  readonly warnings: ReadonlyArray<Warning>;
}

const uncompared: Compared = { replaced: undefined, warnings: [notCompared] };

const judged =
  (input: DeployedSource) =>
  ({ running, sources }: ComparedSources): Compared => {
    if (sources === undefined) return { replaced: running?.id, warnings: [] };
    const missing =
      running === undefined || sources.running === undefined
        ? []
        : missingChanges({ ...sources, running: sources.running, saved: sources.saved.files });
    const warnings: Array<Warning> = [];
    if (missing === undefined) warnings.push(notCompared);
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
    return { replaced: running?.id, warnings };
  };

const compared = (apps: Apps, input: DeployedSource) =>
  Effect.map(
    apps.compareSources({ ...input, characters: compareCharacters }, judged(input)),
    Option.getOrElse(() => uncompared),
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
    const comparing = yield* Effect.forkChild(
      compared(apps, input).pipe(Effect.catchCause(() => Effect.succeed(uncompared))),
      { startImmediately: true },
    );
    const { deployed, replaced, found } = yield* Effect.gen(function* () {
      const deployed = yield* deploy;
      const answer = yield* Effect.timeoutOption(Fiber.join(comparing), compareWait);
      const { replaced, warnings: found } = Option.getOrElse(answer, () => uncompared);
      return { deployed, replaced, found };
    }).pipe(Effect.ensuring(Fiber.interrupt(comparing)));
    const warnings = replaced === deployed.version.id ? uncompared.warnings : found;
    yield* Effect.annotateCurrentSpan(
      "executor.deploy.source_warnings",
      warnings.map(({ code }) => code).join(","),
    );
    return warnings.length === 0
      ? deployed
      : { ...deployed, warnings: [...warnings, ...(deployed.warnings ?? [])] };
  });
