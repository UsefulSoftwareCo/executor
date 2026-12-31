import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { storedPointers } from "../testing/stored-pointers.ts";
import declarations from "./stored-pointers.verifies.ts";

const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(40));

tests(declarations, {
  "earlier-versions-refuse-a-pointer": property(
    { pasted: Text, connection: Text, reference: Text },
    ({ pasted, connection, reference }) =>
      Effect.gen(function* () {
        const values = { region: pasted };
        const references = { key: { source: "1password", connection, reference } };
        const refused = { refused: "CredentialsError" };
        expect(yield* storedPointers("acc_one", values, references)).toEqual({
          now: { values, references },
          before: refused,
          withoutFirstByte: refused,
          elsewhere: refused,
        });
      }),
  ),
});
