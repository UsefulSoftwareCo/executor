import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  accountKinds,
  people,
  workflowRunDatabase,
  workflowRunHost,
} from "../testing/workflow-run-access.ts";
import declarations from "./workflow-run-access.verifies.ts";

const Kinds = Schema.Array(
  Schema.Literals(["own", "own", "shared", "shared", ...accountKinds]),
).check(Schema.isBetweenLength(0, 2));
const Run = Schema.Struct({
  actor: Schema.NullOr(Schema.Literals(["plain", "plain", ...people])),
  scope: Schema.Literals(["user", "app"]),
  version: Schema.Literals(["first", "first", "second"]),
  user: Kinds,
  app: Kinds,
});
const Fault = Schema.Struct({
  version: Schema.Literals(["first", "other-app", "broken", "gone"]),
  place: Schema.Literals(["here", "other-app", "other-owner", "gone"]),
});
const Page = Schema.Struct({
  runs: Schema.Array(Run).check(Schema.isBetweenLength(0, 12)),
  faults: Schema.Array(Fault).check(Schema.isBetweenLength(0, 2)),
});
const good: typeof Run.Type = {
  actor: null,
  scope: "user",
  version: "first",
  user: [],
  app: [],
};

tests(declarations, {
  "page-shows-what-each-run-allows": property(
    {
      audience: Schema.Literals(["private", "groups", "everyone"]),
      pages: Schema.Array(Page).check(Schema.isBetweenLength(1, 6)),
      leaving: Schema.Literals(["plain", "creator", "admin", "grouped"]),
      losing: Schema.Literals(["own", "shared"]),
    },
    ({ audience, pages, leaving, losing }) =>
      Effect.gen(function* () {
        const host = yield* workflowRunHost(audience);
        let index = 0;
        const saved = yield* Effect.forEach(pages, ({ runs, faults }) =>
          Effect.forEach(
            [
              ...runs.map((run) => ({ ...run, place: "here" as const })),
              ...faults.map((fault) => ({ ...good, ...fault })),
            ],
            (run) => host.save(run, index++),
          ),
        );
        const same = Effect.fnUntraced(function* (when: string) {
          for (const person of people)
            for (const page of saved.flatMap((once) => [once, [...once, ...once.slice(0, 2)]])) {
              const now = yield* host.together(person, page);
              const before = yield* host.oneByOne(person, page);
              const refusals = yield* host.refusals(page);
              if (refusals.size > 1 && "refused" in before && refusals.has(before.refused)) {
                expect(now, `${person} ${when}`).toHaveProperty("refused");
                expect([...refusals], `${person} ${when}`).toContain(
                  "refused" in now ? now.refused : undefined,
                );
              } else expect(now, `${person} ${when}`).toEqual(before);
            }
          for (const { id } of saved.flat())
            expect(yield* host.single(id), `${id} ${when}`).toEqual(yield* host.singleBefore(id));
        });
        yield* same("at first");
        yield* host.removeMember(leaving);
        yield* same(`once ${leaving} left`);
        yield* host.removeAccount(losing);
        yield* same(`once the ${losing} account was removed`);
        yield* host.removeApp;
        yield* same("once the app was removed");
      }).pipe(Effect.provide(workflowRunDatabase)),
    {
      runs: 6,
      regressions: {
        "every kind of run on one page": {
          audience: "everyone",
          leaving: "creator",
          losing: "own",
          pages: [
            {
              faults: [],
              runs: accountKinds.flatMap((kind) =>
                (["user", "app"] as const).flatMap((scope) =>
                  (["first", "second"] as const).flatMap((version) => [
                    { actor: null, scope, version, user: [kind], app: [] },
                    { actor: "plain" as const, scope, version, user: [], app: [kind] },
                  ]),
                ),
              ),
            },
            ...(["other-app", "other-owner", "gone"] as const).map((place) => ({
              runs: [good],
              faults: [{ version: "first" as const, place }],
            })),
            {
              runs: [good],
              faults: [
                { version: "gone", place: "here" },
                { version: "broken", place: "here" },
              ],
            },
            {
              runs: [],
              faults: [
                { version: "broken", place: "here" },
                { version: "gone", place: "here" },
              ],
            },
            ...(["other-app", "broken", "gone"] as const).flatMap((version) =>
              (["here", "other-owner", "other-app"] as const).map((place) => ({
                runs: [good],
                faults: [{ version, place }],
              })),
            ),
          ],
        },
      },
    },
  ),
  "page-hides-what-a-person-may-not-see": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* workflowRunHost("groups");
        const runs = yield* Effect.forEach(
          [
            good,
            { ...good, actor: "plain" as const },
            { ...good, actor: "grouped" as const },
            { ...good, user: ["own"] as const },
            { ...good, user: ["other"] as const },
            { ...good, version: "second" as const, user: ["shared"] as const },
            { ...good, app: ["shared"] as const },
            { ...good, app: ["left"] as const },
            { ...good, app: ["unlinked"] as const },
            { ...good, app: ["gone"] as const },
          ],
          (run, index) => host.save({ ...run, place: "here" }, index),
        );
        const seen = (person: (typeof people)[number]) =>
          Effect.map(host.together(person, runs), (outcome) =>
            "seen" in outcome ? outcome.seen.map((id) => Number(id.slice(4))) : outcome.refused,
          );
        expect(yield* seen("grouped")).toEqual([0, 2, 6]);
        for (const person of ["plain", "creator", "admin", "owner", "left"] as const)
          expect(yield* seen(person), person).toBe("OrganizationForbidden:");
        const anyOwner = yield* host.pinnedByAnyOwner(runs);
        expect(anyOwner.map((saved) => saved.actor)).toEqual([
          null,
          "plain",
          "grouped",
          ...Array(7).fill(null),
        ]);
        yield* host.shareWithEveryone;
        expect(yield* seen("plain")).toEqual([0, 1, 3, 6]);
        expect(yield* seen("admin")).toEqual([0, 4, 6]);
        expect(yield* seen("left")).toBe("OrganizationForbidden:");
        yield* host.removeMember("creator");
        expect(yield* seen("plain"), "the shared account's owner left").toEqual([0, 1, 3]);
      }).pipe(Effect.provide(workflowRunDatabase)),
    { runs: 1 },
  ),
  "page-costs-the-same-at-any-length": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* workflowRunHost("everyone");
        const runs = yield* Effect.forEach(Array.from({ length: 100 }).keys(), (index) =>
          host.save(
            {
              ...good,
              version: index % 2 === 0 ? "first" : "second",
              user: index % 2 === 0 ? ["own"] : [],
              app: ["shared"],
              place: "here",
            },
            index,
          ),
        );
        const one = yield* host.counted(host.together("plain", runs.slice(0, 1)));
        const page = yield* host.counted(host.together("plain", runs));
        const before = yield* host.counted(host.oneByOne("plain", runs));
        expect(page.value).toEqual(before.value);
        expect(page.value).toMatchObject({ seen: { length: 100 } });
        expect(page.statements).toBe(one.statements);
        expect(page.statements).toBeLessThanOrEqual(6);
        expect(before.statements).toBeGreaterThan(300);
      }).pipe(Effect.provide(workflowRunDatabase)),
    { runs: 1 },
  ),
});
