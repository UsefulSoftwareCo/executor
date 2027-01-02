import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { coordinatorFor } from "../testing/sleeping-coordinator.ts";
import declarations from "./schedule-alarm.verifies.ts";

const second = 1_000;
const minute = 60 * second;
const hour = 60 * minute;
const length = 3 * hour;
const within = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

const Work = Schema.Struct({
  kind: Schema.Literals(["schedule", "delivery", "webhook source", "subscription"]),
  written: within(0, hour),
  waits: within(0, hour),
  wakeLost: Schema.Boolean,
  moved: Schema.Boolean,
});
const Trouble = Schema.Struct({
  kind: Schema.Literals(["none", "restart", "forgotten alarm", "held alarm", "outage"]),
  at: within(0, 2 * hour),
  lasts: within(0, 20 * minute),
});

const troubleOf = ({ kind, at, lasts }: typeof Trouble.Type) => {
  switch (kind) {
    case "none":
      return {};
    case "restart":
      return { restartsAt: at };
    case "forgotten alarm":
      return { forgetsAt: at };
    case "held alarm":
      return { holdsFrom: at };
    case "outage":
      return { outage: { from: at, until: at + lasts } };
  }
};

tests(declarations, {
  "a-quiet-coordinator-sleeps": property(
    { ahead: within(0, 24), inherited: Schema.Boolean },
    ({ ahead, inherited }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const due = (24 + ahead) * hour;
        const { passes, looks } = yield* coordinatorFor(
          clock,
          6 * hour,
          [{ kind: "schedule", written: 0, due, dueBefore: due, wakeLost: true }],
          {},
          inherited ? due : null,
        );
        expect(looks).toBeLessThanOrEqual(6 * 60);
        expect(passes.length).toBeLessThanOrEqual(6);
        for (const [index, at] of [...passes, 6 * hour].entries())
          expect(at - (passes[index - 1] ?? 0)).toBeLessThanOrEqual(hour + minute);
      }),
    {
      runs: 2,
      regressions: {
        "an alarm the version before set for tomorrow": { ahead: 0, inherited: true },
        "no alarm yet": { ahead: 0, inherited: false },
      },
    },
  ),
  "due-work-starts-on-time": property(
    { work: Schema.Array(Work).check(Schema.isBetweenLength(1, 4)), trouble: Trouble },
    ({ work, trouble }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const all = work.map(({ kind, written, waits, wakeLost, moved }) => ({
          kind,
          written,
          due: written + waits,
          dueBefore: moved ? length : undefined,
          wakeLost,
        }));
        const { started } = yield* coordinatorFor(clock, length, all, troubleOf(trouble));
        for (const [index, each] of all.entries()) {
          const known = each.wakeLost ? each.written + minute : each.written;
          const looked =
            each.kind === "schedule" ||
            each.kind === "delivery" ||
            (each.due === each.written && !each.wakeLost);
          const ready = Math.max(each.due, known) + (looked ? 0 : minute);
          const over = {
            none: 0,
            restart: 0,
            "forgotten alarm": trouble.at,
            "held alarm": Math.max(trouble.at, each.due),
            outage: trouble.at + trouble.lasts,
          }[trouble.kind];
          const troubled = over === 0 ? 0 : over + minute + 5 * second;
          expect(started[index], JSON.stringify(each)).toBeGreaterThanOrEqual(each.due);
          expect(started[index], JSON.stringify(each)).toBeLessThanOrEqual(
            Math.max(ready, troubled) + 2 * second,
          );
        }
      }),
    {
      runs: 40,
      regressions: {
        "a schedule whose wake was lost": {
          work: [
            {
              kind: "schedule",
              written: 10 * minute,
              waits: 2 * minute,
              wakeLost: true,
              moved: false,
            },
          ],
          trouble: { kind: "none", at: 0, lasts: 0 },
        },
        "a schedule moved forward whose wake was lost": {
          work: [
            {
              kind: "schedule",
              written: 10 * minute,
              waits: 2 * minute,
              wakeLost: true,
              moved: true,
            },
          ],
          trouble: { kind: "none", at: 0, lasts: 0 },
        },
        "a webhook retry while everything sleeps": {
          work: [
            {
              kind: "webhook source",
              written: 0,
              waits: 5 * minute,
              wakeLost: false,
              moved: false,
            },
          ],
          trouble: { kind: "none", at: 0, lasts: 0 },
        },
        "a subscription runs out after a restart": {
          work: [
            { kind: "subscription", written: 0, waits: 30 * minute, wakeLost: true, moved: false },
          ],
          trouble: { kind: "restart", at: 10 * minute, lasts: 0 },
        },
        "a schedule due during an outage": {
          work: [
            { kind: "schedule", written: 0, waits: 12 * minute, wakeLost: false, moved: false },
          ],
          trouble: { kind: "outage", at: 10 * minute, lasts: 20 * minute },
        },
        "an alarm the runtime holds": {
          work: [
            { kind: "schedule", written: 0, waits: 12 * minute, wakeLost: false, moved: false },
          ],
          trouble: { kind: "held alarm", at: 10 * minute, lasts: 0 },
        },
      },
    },
  ),
});
