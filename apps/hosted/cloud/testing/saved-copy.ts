import {
  AppCodeId,
  SourceCommit,
  SourceError,
  SourceFiles,
  type RepositoryBackend,
} from "@executor-js/sdk/core";
import { Effect } from "effect";
import { cachedWorkspaces } from "../src/implementation/workspace-cache.ts";
import { workspaceObjects } from "../src/implementation/workspace-objects.ts";

const code = AppCodeId.make("code_invoices");
const commitOf = (letter: string) => SourceCommit.make(letter.repeat(40));

interface Copy {
  readonly characters: number;
  readonly commit: string;
}
const bodyOf = ({ characters, commit }: Copy) =>
  new TextEncoder().encode(
    JSON.stringify({
      commit: commitOf(commit),
      files: [{ path: "index.ts", content: "x".repeat(characters) }],
    }),
  );

export const readBeside = (input: {
  readonly copy: Copy;
  readonly savedMeanwhile?: Copy;
  readonly repository: Copy;
  readonly limit: number;
}) =>
  Effect.gen(function* () {
    let stored = bodyOf(input.copy);
    let asked = 0;
    let largestLoaded = 0;
    const next = () => {
      asked += 1;
      if (asked === 2 && input.savedMeanwhile !== undefined) stored = bodyOf(input.savedMeanwhile);
      const body = stored;
      return {
        etag: "etag",
        size: body.length,
        readable: new Blob([body]).stream(),
        bytes: () =>
          Effect.sync(() => {
            largestLoaded = Math.max(largestLoaded, body.length);
            return body;
          }),
      };
    };
    let forgotten = false;
    const bucket = {
      head: () => Effect.sync(next),
      get: () => Effect.sync(next),
      put: () =>
        Effect.sync(() => {
          forgotten = true;
          return { etag: "etag" };
        }),
    } as unknown as Parameters<typeof workspaceObjects>[0];
    const git = {
      head: () => Effect.succeed(commitOf(input.repository.commit)),
      readWithin: (_code, _ref, bytes) =>
        input.repository.characters > bytes
          ? Effect.fail(new SourceError({ reason: "limit" }))
          : Effect.succeed({
              commit: commitOf(input.repository.commit),
              files: SourceFiles.make([
                { path: "index.ts", content: "x".repeat(input.repository.characters) },
              ]),
            }),
    } satisfies Partial<RepositoryBackend> as unknown as RepositoryBackend;
    const sources = cachedWorkspaces(git, workspaceObjects(bucket), (work) =>
      Effect.as(work, true),
    );
    const read = yield* sources.readWithin(code, "main", input.limit);
    return { commit: read.commit.slice(0, 1), largestLoaded, forgotten };
  });
