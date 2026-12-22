import { Effect, Option, Schema } from "effect";

export const PublishedRelease = Schema.Struct({
  id: Schema.Number,
  draft: Schema.Boolean,
  tag_name: Schema.String,
  assets: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      name: Schema.String,
      size: Schema.Number,
      state: Schema.String,
    }),
  ),
});
const Pages = Schema.Array(Schema.Array(PublishedRelease));

export const findPublishedRelease = <E, R>(
  githubApi: (args: ReadonlyArray<string>) => Effect.Effect<unknown, E, R>,
  repository: string,
  tag: string,
) =>
  githubApi([`repos/${repository}/releases?per_page=100`, "--paginate", "--slurp"]).pipe(
    Effect.map((listed) =>
      Option.fromNullishOr(
        Schema.decodeUnknownSync(Pages)(listed)
          .flat()
          .find((release) => release.tag_name === tag),
      ),
    ),
  );
