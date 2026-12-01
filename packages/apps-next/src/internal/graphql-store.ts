import { Effect, Option, Predicate, Schema } from "effect";
import * as CatalogStore from "./catalog-store.ts";
import { Definition } from "./graphql-schema.ts";

const Listed = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: Schema.Record(Schema.String, Schema.Unknown),
  readOnly: Schema.Boolean,
});
export type Listed = typeof Listed.Type;

const decodePage = Schema.decodeUnknownOption(Schema.Array(Listed));
const decodeBucket = Schema.decodeUnknownOption(Schema.Record(Schema.String, Definition));

export interface Kept {
  readonly revision: string;
  readonly at: number;
  readonly pages: number;
  readonly buckets: number;
}

const keptOf = (pointer: CatalogStore.Pointer): Kept => ({
  revision: pointer.revision,
  at: pointer.storedAt,
  pages: pointer.pieces["page"] ?? 0,
  buckets: pointer.pieces["tool"] ?? 0,
});

export const accountOf = (pointer: CatalogStore.Pointer): string | undefined =>
  Predicate.hasProperty(pointer.meta, "account") && typeof pointer.meta.account === "string"
    ? pointer.meta.account
    : undefined;

const listedOf = (definition: Definition): Listed => ({
  name: definition.name,
  description: definition.description,
  inputSchema: definition.inputSchema,
  readOnly: definition.kind === "query",
});

/**
 * One part's introspected catalog in the app's `KeyValueStore`, through the shared
 * `CatalogStore`, kept per scope (a member, or the app's own client): the listing in pages,
 * and each root field's definition in hash buckets, so a call reads one bucket.
 */
export const catalogStore = (part: string, scope: string) =>
  Effect.gen(function* () {
    const store = yield* CatalogStore.make(
      `apps/graphql/${encodeURIComponent(part)}/${encodeURIComponent(scope)}`,
    );
    const manifest = Effect.map(store.pointer, (pointer) =>
      pointer === undefined ? Option.none<Kept>() : Option.some(keptOf(pointer)),
    );
    const listing = (kept: Kept) =>
      Effect.forEach(
        Array.from({ length: kept.pages }, (_, index) => index),
        (index) =>
          Effect.map(store.piece(kept.revision, "page", index), (value) =>
            value === undefined ? Option.none() : decodePage(value),
          ),
      ).pipe(
        Effect.map((pages) =>
          pages.every(Option.isSome)
            ? Option.some(pages.flatMap((page) => page.value))
            : Option.none(),
        ),
      );
    const bucketIn = (kept: Kept, name: string) =>
      store.piece(kept.revision, "tool", CatalogStore.bucketOf(name, kept.buckets));
    const definition = (name: string) =>
      Effect.gen(function* () {
        const first = yield* manifest;
        if (Option.isNone(first) || first.value.buckets === 0)
          return { listed: Option.isSome(first), definition: undefined };
        let kept = first.value;
        let bucket = yield* bucketIn(kept, name);
        if (bucket === undefined) {
          const again = yield* manifest;
          if (Option.isSome(again) && again.value.revision !== kept.revision) {
            kept = again.value;
            bucket = kept.buckets === 0 ? undefined : yield* bucketIn(kept, name);
          }
        }
        const decoded = bucket === undefined ? Option.none() : decodeBucket(bucket);
        return {
          listed: true,
          definition: Option.isSome(decoded) ? decoded.value[name] : undefined,
        };
      });
    const replace = (definitions: ReadonlyArray<Definition>, account: string | undefined) =>
      Effect.gen(function* () {
        const revision = yield* CatalogStore.revisionOf(JSON.stringify(definitions));
        const listed = definitions.map(listedOf);
        const pointer = yield* store.pointer;
        if (
          pointer !== undefined &&
          pointer.revision === revision &&
          accountOf(pointer) === account
        )
          return yield* store.touch(pointer);
        return yield* store.publish(
          revision,
          {
            page: CatalogStore.paginate(listed),
            tool: CatalogStore.bucketize(
              definitions.map((definition) => [definition.name, definition] as const),
            ),
          },
          account === undefined ? undefined : { account },
        );
      });
    return {
      pointer: store.pointer,
      listing: (pointer: CatalogStore.Pointer, account: string | undefined) =>
        Effect.flatMap(listing(keptOf(pointer)), (listed) =>
          Option.isSome(listed)
            ? Effect.succeed(listed)
            : Effect.flatMap(store.pointer, (again) =>
                again !== undefined &&
                again.revision !== pointer.revision &&
                accountOf(again) === account
                  ? listing(keptOf(again))
                  : Effect.succeed(listed),
              ),
        ),
      definition,
      replace,
    };
  });
