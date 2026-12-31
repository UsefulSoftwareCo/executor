import {
  SourceError,
  SourceFiles,
  isServedAsIsPath,
  sourceFits,
  type RepositoryBackend,
  type SourceCommit,
} from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import type { ArtifactsTokens } from "../contracts/artifacts-tokens.ts";

const blobsPerCall = 500;

export const readWithin =
  (tokens: Pick<ArtifactsTokens, "resolve" | "tree" | "blobs">): RepositoryBackend["readWithin"] =>
  (id, ref, bytes) =>
    Effect.gen(function* () {
      const resolved = yield* tokens.resolve(id, ref);
      if (resolved === null) return yield* new SourceError({ reason: "not-found" });
      const entries = (yield* tokens.tree(id, resolved.tree)).filter(
        (entry) => entry.type === "blob" && !isServedAsIsPath(true, entry.path),
      );
      if (!sourceFits(entries.length, 0)) return yield* new SourceError({ reason: "limit" });
      const objects = [...new Set(entries.map(({ object }) => object))];
      const contents = new Map<string, Uint8Array>();
      let left = bytes;
      for (let from = 0; from < objects.length; from += blobsPerCall)
        for (const blob of yield* tokens.blobs(
          id,
          objects.slice(from, from + blobsPerCall),
          "bytes",
          left,
        )) {
          left -= blob.size;
          if (left < 0 || blob.bytes === null) return yield* new SourceError({ reason: "limit" });
          contents.set(blob.object, blob.bytes);
        }
      if (entries.reduce((sum, { object }) => sum + (contents.get(object)?.length ?? 0), 0) > bytes)
        return yield* new SourceError({ reason: "limit" });
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const files = yield* Effect.forEach(entries, ({ path, object }) =>
        Effect.try({
          try: () => ({ path, content: decoder.decode(contents.get(object)) }),
          catch: () => new SourceError({ reason: "invalid-source" }),
        }),
      );
      return {
        commit: resolved.commit as typeof SourceCommit.Type,
        files: yield* Schema.decodeUnknownEffect(SourceFiles)(files).pipe(
          Effect.mapError(() => new SourceError({ reason: "invalid-source" })),
        ),
      };
    }).pipe(Effect.withSpan("source.git.read_within"));
