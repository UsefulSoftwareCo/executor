import { OwnerId, SourceFiles, VersionBuildFailed } from "@executor-js/sdk/core";
import { Duration, Schema } from "effect";
import {
  appRemovedMessage,
  describing,
  noAnswerWithin,
  unfinishedBuild,
  unfinishedLoad,
} from "../src/contracts/deploy-texts.ts";
import { appLoadLimit } from "../src/contracts/limits.ts";
import { appRemovingMessage, formatTakenMessage } from "../src/node/control-plane.ts";
import { withFormatMismatch } from "../src/node/format-mismatch.ts";

export const buildReport = "The build's own report";

const reported = (files: SourceFiles, report = buildReport) =>
  withFormatMismatch(
    files,
    new VersionBuildFailed({
      owner: OwnerId.make("local"),
      name: "app",
      stage: "compile",
      reason: report,
      message: report,
      recovery: { action: "Fix the source.", instructions: "Nothing was changed." },
    }),
  ).message;

const sourceOf = (index: string, version?: string) =>
  SourceFiles.make([
    { path: "index.ts", content: index },
    {
      path: "package.json",
      content: JSON.stringify({ dependencies: version === undefined ? {} : { apps: version } }),
    },
  ]);

export const reportedFor = (index: string, version?: string, report?: string) =>
  reported(sourceOf(index, version), report);

const failedAt = (stage: "compile" | "declaration" | "migrate", reason: string) =>
  new VersionBuildFailed({
    owner: OwnerId.make("local"),
    name: "app",
    stage,
    reason,
    message: `App build failed at the ${stage} stage: ${reason}`,
  });

const loadLimit = Duration.format(Duration.millis(appLoadLimit.ms));

export const unansweredDescribe = noAnswerWithin(describing, 15_000);

export const checkedFirst = [
  unfinishedBuild("metadata", 120),
  unfinishedBuild("silence", 45),
  unfinishedBuild("silence", 0.5),
  unfinishedBuild("install", 240),
  unfinishedBuild("build", 240),
  unfinishedBuild("queue", 240),
] as const;

export const uncertainFailures = [
  ...checkedFirst.map((reason) => failedAt("compile", reason)),
  failedAt("declaration", unfinishedLoad(loadLimit, false)),
  failedAt("declaration", unfinishedLoad(loadLimit, true)),
  failedAt("declaration", unansweredDescribe),
  failedAt("declaration", formatTakenMessage),
  failedAt("migrate", "0002_notes failed: no such column"),
];

export const unansweredDeclaration = failedAt("declaration", "The connection was lost.");

export const removalFailures = [
  new VersionBuildFailed({
    owner: OwnerId.make("local"),
    name: "app",
    reason: appRemovingMessage,
    message: appRemovingMessage,
  }),
  failedAt("declaration", appRemovingMessage),
  failedAt("declaration", appRemovedMessage),
];

export const answeredFor = (error: VersionBuildFailed, index: string, version: string) =>
  withFormatMismatch(sourceOf(index, version), error);

export const onTheWire = Schema.encodeUnknownEffect(Schema.toCodecJson(VersionBuildFailed));

export const reportedForUnreadable = () =>
  reported([
    {
      path: "index.ts",
      get content() {
        return decodeURIComponent("%");
      },
    },
  ]);
