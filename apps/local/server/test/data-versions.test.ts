import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { releaseOpens } from "../src/implementation/data-versions.ts";
import declarations from "./data-versions.verifies.ts";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const release = (beta: number) => `2.0.0-beta.${beta}`;

const raisedByUnpublished = [130, 145, 160];
const storageOf = (beta: number) =>
  beta < 86
    ? 17
    : beta < 87
      ? 18
      : beta < 100
        ? 20
        : 21 + raisedByUnpublished.filter((raised) => raised <= beta).length;

tests(declarations, {
  "never-wrong-about-a-release": property(
    {
      target: between(49, 170),
      last: between(49, 170),
      used: Schema.Array(between(123, 170)).check(Schema.isMaxLength(4)),
    },
    ({ target, last, used }) =>
      Effect.sync(() => {
        const recorded = Object.fromEntries(
          used.map((beta) => [release(beta), `4.0.${storageOf(beta)}`]),
        );
        const data = { storage: `4.0.${storageOf(last)}`, needsEarlierRelease: false };
        const opens = releaseOpens(release(target), data, recorded);
        const can = storageOf(target) >= storageOf(last);
        if (opens.answer === "yes") expect(can, "a release said to open the data").toBe(true);
        if (opens.answer === "no") expect(can, "a release said not to open the data").toBe(false);
        if ("from" in opens && opens.from !== undefined)
          expect(
            storageOf(Number(opens.from.split("beta.")[1])),
            "the first release said to open it",
          ).toBeGreaterThanOrEqual(storageOf(last));
        if (target <= 122 || used.includes(target))
          expect(opens.answer, "a release whose storage version is known").toBe(can ? "yes" : "no");
        expect(releaseOpens(release(target), undefined, recorded).answer).toBe("unknown");
        if (target > 85)
          expect(
            releaseOpens(release(target), { ...data, needsEarlierRelease: undefined }, recorded)
              .answer,
            "data that may need beta 85 first",
          ).toBe("unknown");
      }),
  ),
});
