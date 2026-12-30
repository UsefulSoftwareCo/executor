/** The Effect 4 names of effect4.md, each used once, so they compile. effect4.test.ts has the old ones. */
import { Context, Effect, Layer, Option, Schema, SchemaGetter, Struct } from "effect";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

// #region schema
// A rule on a value goes in `check`, several at once if there are several.
export const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
export const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80));
export const Rating = Schema.Finite.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 5 }),
);
export const Even = Schema.Finite.check(
  Schema.makeFilter((n) => n % 2 === 0 || "must be an even number"),
);

// Several schemas, and several literals, are an array.
export const DayOrRating = Schema.Union([Day, Rating]);
export const Size = Schema.Literals(["small", "large"]);
export const Point = Schema.Tuple([Schema.Finite, Schema.Finite]);

export const Book = Schema.Struct({
  title: Name.annotate({ description: "The book's title" }),
  note: Schema.optionalKey(Schema.String),
  copies: Schema.Finite.pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});
export const Title = Book.mapFields(Struct.pick(["title"]));

// One value in another's place: text such as "12.50" outside, a number of cents inside.
export const Cents = Schema.String.pipe(
  Schema.decodeTo(Schema.Finite, {
    decode: SchemaGetter.transform((text) => Math.round(Number(text) * 100)),
    encode: SchemaGetter.transform((cents) => (cents / 100).toFixed(2)),
  }),
);

// Decoding that can fail is an Effect under its own name.
export const parseBook = Schema.decodeUnknownEffect(Schema.fromJsonString(Book));
// #endregion schema

// #region effect
export class Shelf extends Context.Service<Shelf, { readonly name: string }>()("my-app/Shelf") {
  // Also for a layer that opens something and closes it again (Effect 3: Layer.scoped).
  static readonly layer = Layer.effect(
    Shelf,
    Effect.acquireRelease(Effect.succeed({ name: "main" }), () => Effect.log("closed")),
  );
}

export const shelfName = Effect.gen(function* () {
  const shelf = yield* Shelf;
  const book = yield* parseBook(`{"title":"Dune"}`).pipe(
    Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(undefined) }),
    Effect.catch(() => Effect.succeed(undefined)),
  );
  return Option.getOrElse(Option.fromNullishOr(book?.title), () => shelf.name);
});
// #endregion effect

// #region http-api
// An endpoint takes everything in its options; `HttpApiBuilder.layer` serves the API.
export class Books extends HttpApiGroup.make("books").add(
  HttpApiEndpoint.get("get", "/api/books/:id", {
    params: { id: Schema.NumberFromString },
    success: Book,
  }),
) {}
export class Api extends HttpApi.make("library").add(Books) {}

const BooksLive = HttpApiBuilder.group(Api, "books", (handlers) =>
  handlers.handle("get", ({ params }) => Effect.succeed({ title: `Book ${params.id}`, copies: 1 })),
);
export const app = HttpApiBuilder.layer(Api).pipe(Layer.provide(BooksLive));
// #endregion http-api
