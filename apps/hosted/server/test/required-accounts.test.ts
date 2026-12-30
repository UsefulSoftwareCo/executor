import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  requirements,
  storedVersions,
  unneeded,
  versionId,
  versionsDatabase,
} from "../testing/required-accounts.ts";
import declarations from "./required-accounts.verifies.ts";

const Name = Schema.Literals(["mine", "team", 'the "quoted" one', "équipe 🧪"]);
const Cardinality = Schema.Literals(["one", "many"]);
const Slot = Schema.Struct({
  name: Name,
  scope: Schema.Literals(["user", "app", "unrecorded"]),
  cardinality: Cardinality,
  provider: Schema.Literal("recorded"),
});
const DamagedSlot = Schema.Struct({
  name: Name,
  scope: Schema.Literals(["user", "app", "unrecorded", "unknown", "null"]),
  cardinality: Schema.Literals(["one", "many", "unrecorded"]),
  provider: Schema.Literals(["recorded", "unrecorded"]),
});
const Slots = Schema.Array(Slot).check(Schema.isMaxLength(4));
const Versions = Schema.Array(Slots).check(Schema.isBetweenLength(1, 6));
const AnyVersion = Schema.Union([
  Slots,
  Schema.Array(DamagedSlot).check(Schema.isBetweenLength(1, 2)),
  Schema.Literal("gone"),
]);
const slot = { name: "mine", scope: "user", cardinality: "one", provider: "recorded" } as const;

type Required = Effect.Success<Effect.Success<ReturnType<typeof storedVersions>>["required"]>;
const slotNames = (required: Required) =>
  "answered" in required
    ? Object.fromEntries(
        [...required.answered].map(([id, { accounts }]) => [id, Object.keys(accounts)]),
      )
    : undefined;

tests(declarations, {
  "answers-as-the-full-read": property(
    { versions: Schema.Array(AnyVersion).check(Schema.isBetweenLength(1, 12)) },
    ({ versions }) =>
      Effect.gen(function* () {
        const host = yield* storedVersions(
          versions.map((version) => (version === "gone" ? undefined : requirements(version))),
        );
        const answered = yield* host.fullRead;
        const required = yield* host.required;
        expect(required).toEqual({ answered });
        expect(slotNames(required)).toEqual(slotNames({ answered }));
      }).pipe(Effect.provide(versionsDatabase)),
    {
      runs: 6,
      regressions: {
        "every kind of version": {
          versions: [
            [],
            [slot, { ...slot, name: "team", scope: "app", cardinality: "many" }],
            [{ ...slot, scope: "unrecorded" }],
            [{ ...slot, scope: "unknown" }],
            [{ ...slot, scope: "null" }],
            [slot, { ...slot, name: "team", provider: "unrecorded" }],
            [{ ...slot, cardinality: "unrecorded" }],
            "gone",
          ],
        },
      },
    },
  ),
  "an-unscoped-slot-is-the-users": property(
    { cardinality: Cardinality },
    ({ cardinality }) =>
      Effect.gen(function* () {
        const host = yield* storedVersions([
          requirements([{ ...slot, scope: "unrecorded", cardinality }]),
        ]);
        expect(yield* host.required).toEqual({
          answered: new Map([
            [
              versionId(0),
              { accounts: { mine: { scope: "user", provider: "prv_any", cardinality } } },
            ],
          ]),
        });
      }).pipe(Effect.provide(versionsDatabase)),
    { runs: 2 },
  ),
  "a-malformed-version-fails-alone": property(
    {
      versions: Versions,
      malformed: Schema.NullOr(Schema.Literals([1, "text", true])),
      stored: Schema.Literals(["accounts", "requirements"]),
    },
    ({ versions, malformed, stored }) =>
      Effect.gen(function* () {
        const host = yield* storedVersions([
          ...versions.map((version) => requirements(version)),
          stored === "accounts" ? { accounts: malformed } : malformed,
          { accounts: [malformed] },
        ]);
        const answered = yield* host.fullRead;
        expect([...answered.keys()]).toHaveLength(versions.length);
        expect(yield* host.required).toEqual({ answered });
      }).pipe(Effect.provide(versionsDatabase)),
    {
      runs: 3,
      regressions: {
        "a number in place of the slots": { versions: [[slot]], malformed: 1, stored: "accounts" },
      },
    },
  ),
  "text-postgres-refuses-fails-alone": property(
    {
      versions: Versions,
      text: Schema.Literals(["a\u0000b", "a\ud800b"]),
      place: Schema.Literals(["icon", "provider"]),
    },
    ({ versions, text, place }) =>
      Effect.gen(function* () {
        const host = yield* storedVersions([
          ...versions.map((version) => requirements(version)),
          requirements([slot], { [place]: text }),
        ]);
        const answered = yield* host.fullRead;
        answered.delete(versionId(versions.length));
        expect([...answered.keys()]).toHaveLength(versions.length);
        expect(yield* host.required).toEqual({ answered });
      }).pipe(Effect.provide(versionsDatabase)),
    { runs: 3 },
  ),
  "leaves-the-rest-in-storage": property(
    { versions: Versions },
    ({ versions }) =>
      Effect.gen(function* () {
        const host = yield* storedVersions([
          requirements([slot]),
          ...versions.map((version) => requirements(version)),
        ]);
        yield* host.required;
        expect(host.sent).toHaveLength(1 + versions.length);
        expect(JSON.stringify(host.sent)).not.toContain(unneeded);
      }).pipe(Effect.provide(versionsDatabase)),
    { runs: 2 },
  ),
});
