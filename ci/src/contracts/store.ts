import { Context, Schema, type Effect, type Option } from "effect";
import {
  Finish,
  ProductFile,
  ProductId,
  ProductInput,
  ProductKey,
  ProductTarget,
  Sha256,
} from "./products.ts";

export const StoredProduct = Schema.Struct({
  id: ProductId,
  target: ProductTarget,
  key: ProductKey,
  versioned: Schema.Boolean,
  finish: Finish,
  inputs: Schema.Array(ProductInput),
  files: Schema.Array(ProductFile),
  seconds: Schema.Number,
  builtOn: Schema.String,
  storedAt: Schema.String,
  details: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  archive: Schema.optional(Schema.Struct({ bytes: Schema.Int, sha256: Sha256 })),
});
export type StoredProduct = typeof StoredProduct.Type;

export class StoreFailed extends Schema.TaggedError<StoreFailed>()("StoreFailed", {
  operation: Schema.Literals(["lookup", "put", "fetch", "history"]),
  product: Schema.String,
  reason: Schema.String,
}) {}

export class ProductStore extends Context.Service<
  ProductStore,
  {
    readonly describe: string;
    readonly retries: Effect.Effect<ReadonlyArray<string>>;
    readonly lookup: (
      id: ProductId,
      key: ProductKey,
    ) => Effect.Effect<Option.Option<StoredProduct>, StoreFailed>;
    readonly fetch: (
      id: ProductId,
      key: ProductKey,
      destination: string,
    ) => Effect.Effect<void, StoreFailed>;
    readonly put: (
      record: StoredProduct,
      directory: string,
      sourceFiles: Readonly<Record<string, string>>,
    ) => Effect.Effect<StoredProduct, StoreFailed>;
    readonly latest: (id: ProductId) => Effect.Effect<Option.Option<StoredProduct>, StoreFailed>;
    readonly sourceFiles: (
      id: ProductId,
      key: ProductKey,
    ) => Effect.Effect<Readonly<Record<string, string>>, StoreFailed>;
  }
>()("ci/ProductStore") {}
