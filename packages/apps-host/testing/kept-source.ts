import { AppId, AppNotDeployed, OwnerId, VersionId, type Executor } from "@executor-js/sdk/core";
import { Effect, Option } from "effect";
import { withKeptSource } from "../src/node/kept-source.ts";
import type { KeptVersion } from "../src/node/version-store.ts";

const app = AppId.make("app_notes");

export const sourceReads = (
  deployed: ReadonlyArray<{ readonly id: string; readonly content: string }>,
) => {
  const kept = deployed.map(({ id, content }, index): KeptVersion => ({
    id,
    owner: "local",
    build: `bld_${id}`,
    sourceCommit: null,
    createdAt: index,
    files: [{ path: "index.ts", content }],
  }));
  const today = {
    get: () => Effect.succeed({ id: app, code: "code_notes", owner: "local" }),
    source: () => Effect.fail(new AppNotDeployed({ app })),
    versions: () => Effect.succeed([]),
  } as unknown as Executor["apps"];
  const reads = withKeptSource({
    apps: today,
    running: () => Effect.succeed(kept.at(-1)),
    versions: {
      record: () => Effect.void,
      list: () =>
        Effect.succeed(
          kept
            .toReversed()
            .map(({ files, ...version }) => ({ ...version, fileCount: files.length })),
        ),
      read: (_app, version) =>
        Effect.succeed(Option.fromUndefinedOr(kept.find(({ id }) => id === version))),
      size: () => Effect.succeedNone,
      forget: () => Effect.void,
    },
  });
  return {
    source: (version?: string, versionOwner = "local") =>
      reads
        .source({
          app,
          versionOwner: OwnerId.make(versionOwner),
          ...(version === undefined ? {} : { version: VersionId.make(version) }),
        })
        .pipe(
          Effect.map(({ id, files }) => ({
            id,
            content: files.flatMap((file) => ("content" in file ? [file.content] : []))[0],
          })),
        ),
    versions: (versionOwner = "local") =>
      Effect.map(reads.versions({ app, versionOwner: OwnerId.make(versionOwner) }), (listed) =>
        listed.map(({ id }) => id),
      ),
  };
};
