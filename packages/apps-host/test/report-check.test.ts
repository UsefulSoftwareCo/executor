import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { checkReport } from "../src/worker/report.ts";
import declarations from "./report-check.verifies.ts";

const choose = <A>(items: ReadonlyArray<A>) =>
  Arbitrary.schema(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: items.length - 1 })),
  ).pipe(Arbitrary.map((position) => items[position] as A));

const valid = (shape: {
  readonly next: number | null;
  readonly pagesChanged: boolean;
  readonly failed: boolean;
  readonly parked: number;
  readonly events: number;
}) => ({
  nextWakeAt: shape.next,
  pagesChanged: shape.pagesChanged,
  status: {
    failure: shape.failed
      ? { reason: "missing-setting", message: "Set TOKEN", settings: ["TOKEN"], at: 1_000 }
      : null,
    parked: Array.from({ length: shape.parked }, (_, at) => ({
      kind: "workflow",
      name: `flow-${at}`,
      runs: at + 1,
    })),
    build: "bld_1",
  },
  batch: { spans: [], logs: [], runs: [] },
  ...(shape.events === 0
    ? {}
    : {
        events: Array.from({ length: shape.events }, (_, at) => ({
          seq: at + 1,
          name: "note.added",
          id: `evt_${at}`,
          occurredAt: 2_000 + at,
          data: { at },
          member: null,
        })),
      }),
  unknownField: { anything: "an app sends" },
});

const shapes = {
  next: choose([null, 0, 1_700_000_000_000]),
  pagesChanged: choose([false, true]),
  failed: choose([false, true]),
  parked: choose([0, 2]),
  events: choose([0, 3]),
};

type Report = ReturnType<typeof valid>;

const without = (report: Report, key: string) =>
  Object.fromEntries(Object.entries(report).filter(([name]) => name !== key));

const corruptions: ReadonlyArray<readonly [string, (report: Report) => unknown]> = [
  ["not an object", () => "report"],
  ["an array", () => []],
  ["nextWakeAt a string", (report) => ({ ...report, nextWakeAt: "soon" })],
  ["nextWakeAt not finite", (report) => ({ ...report, nextWakeAt: Number.POSITIVE_INFINITY })],
  ["nextWakeAt negative", (report) => ({ ...report, nextWakeAt: -1 })],
  ["nextWakeAt past a Date", (report) => ({ ...report, nextWakeAt: 9e15 })],
  ["pagesChanged missing", (report) => without(report, "pagesChanged")],
  ["status missing", (report) => without(report, "status")],
  [
    "a start failure of an unknown reason",
    (report) => ({
      ...report,
      status: {
        ...report.status,
        failure: { reason: "exploded", message: "", settings: [], at: 1 },
      },
    }),
  ],
  [
    "settings not strings",
    (report) => ({
      ...report,
      status: {
        ...report.status,
        failure: { reason: "missing-setting", message: "", settings: [1], at: 1 },
      },
    }),
  ],
  [
    "parked runs a fraction",
    (report) => ({
      ...report,
      status: { ...report.status, parked: [{ kind: "workflow", name: "a", runs: 0.5 }] },
    }),
  ],
  [
    "too many parked entries",
    (report) => ({
      ...report,
      status: {
        ...report.status,
        parked: Array.from({ length: 1_001 }, () => ({ kind: "entity", name: "a", runs: 1 })),
      },
    }),
  ],
  ["build a number", (report) => ({ ...report, status: { ...report.status, build: 1 } })],
  ["batch without spans", (report) => ({ ...report, batch: { logs: [] } })],
  [
    "a batch past its bound",
    (report) => ({ ...report, batch: { spans: Array(20_001).fill({}), logs: [] } }),
  ],
  [
    "an event without a seq",
    (report) => ({
      ...report,
      events: [{ name: "a", id: "b", occurredAt: 1, data: null, member: null }],
    }),
  ],
  [
    "more events than one report carries",
    (report) => ({
      ...report,
      events: Array.from({ length: 101 }, (_, at) => ({
        seq: at + 1,
        name: "a",
        id: `e${at}`,
        occurredAt: 1,
        data: null,
        member: null,
      })),
    }),
  ],
  ["eventsDropped a string", (report) => ({ ...report, eventsDropped: "many" })],
];

tests(declarations, {
  "well-formed-reports-are-kept": property(shapes, (shape) =>
    Effect.sync(() => {
      const raw = valid(shape);
      const checked = checkReport(raw);
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      expect(checked.value).toEqual(without(raw, "unknownField"));
    }),
  ),
  "malformed-reports-are-refused-whole": property(
    { ...shapes, corruption: choose(corruptions) },
    ({ corruption: [what, corrupt], ...shape }) =>
      Effect.sync(() => {
        const checked = checkReport(corrupt(valid(shape)));
        expect(checked.ok, what).toBe(false);
      }),
  ),
});
