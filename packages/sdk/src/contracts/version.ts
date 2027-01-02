/** Immutable versions, source files and expected build errors. */
import { Schema } from "effect";
import { ApiError } from "@executor-js/utils/api-error";
import { RecordedMessage } from "@executor-js/utils/recorded-message";
import { UserFacingError } from "@executor-js/utils/user-facing-error";
import { AppCodeId, AppId, BuildId, VersionId, OwnerId } from "./shared.ts";
import { SourceCommit, StoredSourceFiles } from "./source.ts";

export { SourceFiles, SourceFile, SourceFilePath } from "./source.ts";

/**
 * One immutable source version belonging to a single app code lineage. The deploying app supplies the version owner. `build` points at
 * retained compiled output, so activating any retained version —
 * including rollback — only moves the app's pointer: nothing is rebuilt
 * and no app data or external operations are reversed. The manifest is
 * NOT a build output: uploaded code is evaluated live on each use.
 */
export const VersionMetadata = Schema.Struct({
  id: VersionId,
  code: AppCodeId,
  owner: OwnerId,
  sourceCommit: Schema.NullOr(SourceCommit),
  build: BuildId,
  createdAt: Schema.Date,
});
/** A retained build reference without loading its source files. */
export type VersionMetadata = typeof VersionMetadata.Type;

/** Source inspection explicitly hydrates files; serving and execution use metadata. */
export const Version = Schema.Struct({
  ...VersionMetadata.fields,
  files: StoredSourceFiles,
});

export type Version = typeof Version.Type;

/** Metadata for a retained version, without source contents. */
export const VersionSummary = Schema.Struct({
  id: VersionId,
  code: AppCodeId,
  owner: OwnerId,
  createdAt: Schema.Date,
  fileCount: Schema.Int.check(Schema.isGreaterThan(0)),
});

export type VersionSummary = typeof VersionSummary.Type;

/** No version with this id belongs to the configured app's code lineage. */
export const VersionNotFound = UserFacingError.define({
  tag: "VersionNotFound",
  status: 404,
  fields: { app: AppId, version: VersionId },
  title: "Version no longer available",
  description: "Executor could not find the requested version for this app.",
  recovery: {
    action: "Reload the app to use its current version. If this continues, check Versions.",
    instructions:
      "Read the app’s current active version and retained versions. Check for a stale version reference or an unavailable retained build. Reopen the current version through the supported app flow and verify tool discovery. Do not select a different app or roll back without the user’s choice.",
  },
});
/** Parsed missing version. */
export type VersionNotFound = typeof VersionNotFound.Type;

/** The app changed since the caller read it; retry against the current pointer. */
export const AppVersionChanged = ApiError.define({
  tag: "AppVersionChanged",
  status: 409,
  fields: {
    app: AppId,
    expected: Schema.NullOr(VersionId),
    current: Schema.NullOr(VersionId),
  },
  message:
    "The app's active version changed. Read the latest source and reconcile changes before retrying.",
});
export type AppVersionChanged = typeof AppVersionChanged.Type;

/**
 * A source location. Nested, because runtimes such as Bun set their own `line` and `column`
 * properties on every Error instance. `line` and `column` are both 1-based, and `column` counts
 * UTF-16 code units, as editors and stack traces print them. esbuild reports 0-based columns in
 * UTF-8 bytes and source maps 0-based columns in UTF-16 code units; they are converted where their
 * positions become a `SourceLocation`.
 */
export const SourceLocation = Schema.Struct({
  file: Schema.String.check(Schema.isMaxLength(1024)),
  line: Schema.optional(Schema.Int),
  column: Schema.optional(Schema.Int),
});
export type SourceLocation = typeof SourceLocation.Type;

/** The build step that failed. */
export const BuildStage = Schema.Literals([
  "source",
  "dependencies",
  "compile",
  "declaration",
  "retain",
  /** Applying the app's SQL migrations to its database, before activation. */
  "migrate",
]);

/** What a deploy that failed before it saved anything says first. */
export const nothingDeployed = "This deploy created and changed nothing.";

/**
 * What a deploy of an app built with apps 2 or later says when its build, and the one retry after
 * it, were stopped for using too much memory. The builder only builds: it stores and starts nothing.
 */
export const buildOutOfMemory =
  "The build ran out of memory. Executor tried once more, and that build was stopped too. None of the app's code ran and no new version went live, so a version that was live before still is. Memory grows with all the code and data the app imports, .json files included. Import less of a large package, or load large data while the app runs instead of importing it.";

/**
 * The recovery of a deploy whose build failed before a version was made. `app` is the existing app
 * the deploy was for, with whether it has a version yet where that is known; without one, the
 * deploy was to create it.
 */
export const failedBeforeSaving = (app?: {
  readonly id: AppId;
  readonly hasVersion: boolean | undefined;
}) => ({
  action: `${nothingDeployed} Fix the error, then deploy again.`,
  instructions:
    app === undefined
      ? "The build failed before a version was made, so this deploy made no app. Correct the source as the error says and run the deploy again."
      : app.hasVersion === undefined
        ? `The build failed before a version was made. Correct the source as the error says and deploy it to app ${app.id} again; do not create another app for it.`
        : app.hasVersion
          ? `The build failed before a version was made, so this deploy did not replace the version app ${app.id} runs. Correct the source as the error says and deploy it to ${app.id} again.`
          : `The build failed before a version was made. App ${app.id} exists and has no version yet. Correct the source as the error says and deploy it to ${app.id}; do not create another app for it.`,
});

/** The deploy failed in its build or its migrations. What had already run or changed is not known. */
export class VersionBuildFailed extends Schema.TaggedError<VersionBuildFailed>()(
  "VersionBuildFailed",
  {
    owner: OwnerId,
    name: Schema.NonEmptyString,
    reason: Schema.String,
    /** The build step that failed, when the runtime reported it. */
    stage: Schema.optional(BuildStage),
    /** The first failing source location, when known. */
    location: Schema.optional(SourceLocation),
    /** The stage, location and underlying failure, such as the compiler's own errors. */
    message: Schema.String,
    /** Set only when the deploy is certain to have created and changed nothing. */
    recovery: Schema.optional(
      Schema.Struct({ action: Schema.String, instructions: Schema.String }),
    ),
  },
  {
    httpApiStatus: 422,
    description:
      "Executor could not complete this operation normally. Unless the answer says otherwise, it may have made the app, run its code or migrations, or made the new version live: check the app before you deploy again. Identified by (owner, name). `message` describes the underlying error, such as compiler output or the error the app raised while declaring its requirements, with the failing stage and source location when available. Builds bind no accounts, so it holds no credentials.",
  },
) {
  /** The name is the deployer's and the message quotes their source; telemetry records the stage. */
  get [RecordedMessage]() {
    return this.stage === undefined
      ? "The build failed"
      : `The build failed at its ${this.stage} stage`;
  }
}

/** The compiler exhausted its memory before a new version could be activated. */
export const BuildMemoryExceeded = UserFacingError.define({
  tag: "BuildMemoryExceeded",
  status: 422,
  title: "App build hit the current memory limit",
  description:
    "This app's build needed more memory than Executor currently allows. No new version was activated.",
  recovery: {
    action:
      "Executor already retried with less memory, so the same source is unlikely to build. Move large data from .ts files into .json files that server code imports, or import less of a large package. We plan to raise this limit.",
    instructions:
      "The build ran out of memory while compiling; the app is not too large to run. Do not deploy the same source again. Tell the user it hit a limit that is planned to increase. Memory grows with the total code compiled, so splitting files does not help. If the user wants to deploy now, offer the recovery action's changes. Do not remove features, swap libraries, or prebuild dependencies unless asked.",
  },
});
/** A confirmed compiler memory failure with safe recovery details. */
export type BuildMemoryExceeded = typeof BuildMemoryExceeded.Type;

/**
 * Host-only: the host's compiler, or the runner that reads the build's requirements, did not
 * answer, in time or at all, so the source was not judged and building again may succeed. Only `apps.build` and `apps.deployReplacing` report it; a deploy
 * reports the same failure as `VersionBuildFailed`.
 */
export class BuildUnanswered extends Schema.TaggedError<BuildUnanswered>()("BuildUnanswered", {
  owner: OwnerId,
  name: Schema.NonEmptyString,
}) {}
