import { Effect, Option, Predicate, Schema } from "effect";
import * as CatalogStore from "./catalog-store.ts";
import { Definition } from "./graphql-schema.ts";

/** One root field as a listing names it, without its input schema. */
const Summary = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  readOnly: Schema.Boolean,
});
export type Summary = typeof Summary.Type;

export interface Listed extends Summary {
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

const decodePage = Schema.decodeUnknownOption(Schema.Array(Summary));
const decodeBucket = Schema.decodeUnknownOption(Schema.Record(Schema.String, Definition));

/**
 * What the stored pieces of a revision are. A revision names this with its content, so pieces
 * of another layout are never read as these.
 */
const LAYOUT = "summary pages, definitions in buckets, 2";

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

const summaryOf = (definition: Definition): Summary => ({
  name: definition.name,
  description: definition.description,
  readOnly: definition.kind === "query",
});

/**
 * One part's introspected catalog in the app's `KeyValueStore`, through the shared
 * `CatalogStore`: a pointer per scope (a member, or the app's own client), and the pieces once per
 * content, so members whose endpoints answer the same schema share one copy. The listing's
 * summaries are in pages, and each root field's definition, its input schema included, in hash
 * buckets: a summary listing reads only the pages, a call or a describe one bucket, and a full
 * listing the pages and every bucket.
 */
export const catalogStore = (part: string, scope: string) =>
  Effect.gen(function* () {
    const store = yield* CatalogStore.makeShared(
      `apps/graphql/${encodeURIComponent(part)}/${encodeURIComponent(scope)}`,
      `apps/graphql/${encodeURIComponent(part)}/content`,
    );
    const manifest = Effect.map(store.pointer, (pointer) =>
      pointer === undefined ? Option.none<Kept>() : Option.some(keptOf(pointer)),
    );
    const summaries = (kept: Kept) =>
      Effect.forEach(
        Array.from({ length: kept.pages }, (_, index) => index),
        (index) =>
          Effect.map(store.piece(kept.revision, "page", index), (value) =>
            value === undefined ? Option.none() : decodePage(value),
          ),
      ).pipe(
        Effect.map((pages) =>
          pages.every(Option.isSome)
            ? Option.some<ReadonlyArray<Summary>>(pages.flatMap((page) => page.value))
            : Option.none<ReadonlyArray<Summary>>(),
        ),
      );
    const definitions = (kept: Kept) =>
      Effect.forEach(
        Array.from({ length: kept.buckets }, (_, index) => index),
        (index) =>
          Effect.map(store.piece(kept.revision, "tool", index), (value) =>
            value === undefined ? Option.none() : decodeBucket(value),
          ),
      ).pipe(
        Effect.map((buckets) =>
          buckets.every(Option.isSome)
            ? Option.some<ReadonlyMap<string, Definition>>(
                new Map(buckets.flatMap((bucket) => Object.entries(bucket.value))),
              )
            : Option.none<ReadonlyMap<string, Definition>>(),
        ),
      );
    const full = (kept: Kept) =>
      Effect.gen(function* () {
        const listed = yield* summaries(kept);
        if (Option.isNone(listed)) return Option.none<ReadonlyArray<Listed>>();
        const found = yield* definitions(kept);
        if (Option.isNone(found)) return Option.none<ReadonlyArray<Listed>>();
        const tools: Array<Listed> = [];
        for (const summary of listed.value) {
          const definition = found.value.get(summary.name);
          if (definition === undefined) return Option.none<ReadonlyArray<Listed>>();
          tools.push({ ...summary, inputSchema: definition.inputSchema });
        }
        return Option.some<ReadonlyArray<Listed>>(tools);
      });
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
        const revision = yield* CatalogStore.revisionOf(JSON.stringify([LAYOUT, definitions]));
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
            page: CatalogStore.paginate(definitions.map(summaryOf)),
            tool: CatalogStore.bucketize(
              definitions.map((definition) => [definition.name, definition] as const),
            ),
          },
          account === undefined ? undefined : { account },
        );
      });
    /** `read` of `pointer`, or of the pointer stored now when a publish removed its pieces. */
    const reread =
      <A, E>(read: (kept: Kept) => Effect.Effect<Option.Option<A>, E>) =>
      (pointer: CatalogStore.Pointer, account: string | undefined) =>
        Effect.flatMap(read(keptOf(pointer)), (listed) =>
          Option.isSome(listed)
            ? Effect.succeed(listed)
            : Effect.flatMap(store.pointer, (again) =>
                again !== undefined &&
                again.revision !== pointer.revision &&
                accountOf(again) === account
                  ? read(keptOf(again))
                  : Effect.succeed(listed),
              ),
        );
    return {
      pointer: store.pointer,
      summaries: reread(summaries),
      listing: reread(full),
      definition,
      replace,
    };
  });
