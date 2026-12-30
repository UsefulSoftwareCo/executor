import { expect, it } from "@effect/vitest";
import * as E from "effect";
import * as HttpApi from "effect/http-api";
import { app, Cents, Day, DayOrRating, Even, parseBook, Rating, Title } from "./effect4.ts";
import * as Testing from "apps/testing";

const { Effect, Exit, Schema } = E;

/** The Effect 3 names effect4.md calls gone. One that comes back belongs out of that list. */
const gone: Record<string, ReadonlyArray<string>> = {
  Effect: [
    "catchAll",
    "catchAllCause",
    "catchAllDefect",
    "catchSome",
    "either",
    "zipRight",
    "async",
    "fork",
    "forkDaemon",
    "timeoutFail",
    "timeoutTo",
    "if",
    "unless",
    "dieMessage",
    "Service",
    "Tag",
  ],
  Context: ["Tag"],
  Layer: ["scoped", "unwrapEffect"],
  Option: ["fromNullable"],
  Order: ["number", "string", "reverse"],
  Config: ["string", "number", "integer", "redacted"],
  Cron: ["unsafeParse"],
  DateTime: ["unsafeNow"],
  Schema: [
    "pattern",
    "minLength",
    "int",
    "positive",
    "between",
    "filter",
    "optionalWith",
    "decodeUnknown",
    "parseJson",
    "transform",
  ],
};

it("names only what Effect 4 no longer has", () => {
  const still = Object.entries(gone).flatMap(([module, names]) =>
    names
      .filter((name) => Object.hasOwn(Object(Reflect.get(E, module)), name))
      .map((name) => `${module}.${name}`),
  );
  expect(still).toEqual([]);
  expect(Object.keys(E)).not.toContain("Secret");
  expect(Object.keys(HttpApi.HttpApiBuilder)).not.toContain("api");
});

it("the schemas check what they say", () => {
  expect(Schema.is(Day)("2026-12-30")).toBe(true);
  expect(Schema.is(Day)("30 December")).toBe(false);
  expect(Schema.is(Rating)(6)).toBe(false);
  expect(Schema.is(Even)(3)).toBe(false);
  expect(Schema.is(DayOrRating)(5)).toBe(true);
  expect(Object.keys(Title.fields)).toEqual(["title"]);
  expect(Schema.decodeUnknownSync(Cents)("12.50")).toBe(1250);
  expect(Schema.encodeSync(Cents)(1250)).toBe("12.50");
});

it.effect("a missing count is one copy, and a book with no title is refused", () =>
  Effect.gen(function* () {
    expect(yield* parseBook(`{"title":"Dune"}`)).toEqual({ title: "Dune", copies: 1 });
    expect(Exit.isFailure(yield* Effect.exit(parseBook(`{"title":""}`)))).toBe(true);
  }),
);

it.effect("serves the API", () =>
  Effect.gen(function* () {
    const library = yield* Testing.make(app);
    const answer = yield* library.fetch("/api/books/7", { as: "u1" });
    expect(yield* Effect.promise(() => answer.json())).toEqual({ title: "Book 7", copies: 1 });
  }).pipe(Effect.scoped),
);
