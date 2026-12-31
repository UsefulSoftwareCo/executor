import { OwnerId, SourceFiles, VersionBuildFailed } from "@executor-js/sdk/core";
import { withFormatMismatch } from "../src/node/format-mismatch.ts";

export const buildReport = "The build's own report";

const reported = (files: SourceFiles) =>
  withFormatMismatch(
    files,
    new VersionBuildFailed({
      owner: OwnerId.make("local"),
      name: "app",
      stage: "compile",
      reason: buildReport,
      message: buildReport,
    }),
  ).message;

export const reportedFor = (index: string, version?: string) =>
  reported(
    SourceFiles.make([
      { path: "index.ts", content: index },
      {
        path: "package.json",
        content: JSON.stringify({ dependencies: version === undefined ? {} : { apps: version } }),
      },
    ]),
  );

export const reportedForUnreadable = () =>
  reported([
    {
      path: "index.ts",
      get content() {
        return decodeURIComponent("%");
      },
    },
  ]);
