import { defaultKeyHasher } from "@better-auth/api-key";
import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { hashApiKey } from "../src/implementation/api-key-tokens.ts";
import declarations from "./api-key-hash.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const characters = ["a", "Z", "0", "-", "_", " ", "\u0000", "é", "ß", "鍵", "😀", "￿"] as const;

const key = Arbitrary.all({
  prefix: choose(["", "exp_", "sk_"]),
  parts: Arbitrary.array(choose(characters), { maxLength: 96 }),
  repeat: choose([1, 1, 1, 400]),
}).pipe(Arbitrary.map(({ prefix, parts, repeat }) => prefix + parts.join("").repeat(repeat)));

tests(declarations, {
  "matches-better-auth": property(
    { key },
    ({ key }, context) =>
      Effect.gen(function* () {
        const ours = yield* Effect.promise(() => hashApiKey(key));
        const theirs = yield* Effect.promise(() => defaultKeyHasher(key));
        if (ours.includes("-")) context.reached("hash has + in standard base64");
        if (ours.includes("_")) context.reached("hash has / in standard base64");
        if (/[^ -~]/u.test(key)) context.reached("non-ASCII key");
        if (key.length > 1000) context.reached("long key");
        if (ours !== theirs)
          return yield* new Violation({
            message: `key ${JSON.stringify(key)} hashes to ${ours}; Better Auth stores ${theirs}`,
          });
      }),
    {
      seed: 20261209,
      regressions: {
        empty: { key: "" },
        ascii: { key: "exp_abcDEF0123456789-_" },
        utf8: { key: "sk_ключ-🔑-鍵" },
        long: { key: `exp_${"aB9-_".repeat(400)}` },
        "plus and slash": { key: "exp_" },
      },
      mustReach: [
        "hash has + in standard base64",
        "hash has / in standard base64",
        "non-ASCII key",
        "long key",
      ],
    },
  ),
});
