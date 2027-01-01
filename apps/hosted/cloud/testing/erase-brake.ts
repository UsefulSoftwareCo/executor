import { emptyDatabase } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { eraseBrake } from "../src/implementation/erase-brake.ts";
import { OrganizationEraseBrake } from "../src/infrastructure/organization-removal-workflow.ts";

const stops = "brake/stop/";

export const madeUpBrake = (
  beforeAWrite: (key: string) => Effect.Effect<void> = () => Effect.void,
) => {
  const records = new Map<string, string>();
  const brake = eraseBrake({
    list: (folder) =>
      Effect.sync(() =>
        [...records.keys()].filter((key) => key.startsWith(`${folder}/`)).map((key) => ({ key })),
      ),
    read: (key) => Effect.sync(() => records.get(key) ?? null),
    write: (key, text) =>
      Effect.andThen(
        beforeAWrite(key),
        Effect.sync(() => void records.set(key, text)),
      ),
  });
  const latest = Effect.sync(() =>
    [...records.keys()].reduce(
      (last, key) =>
        key.startsWith(stops) ? Math.max(last, Number(key.slice(stops.length))) : last,
      0,
    ),
  );
  const spoil = Effect.map(latest, (stop) => void records.set(`${stops}${stop}`, "{"));
  return { ...brake, latest, spoil };
};

export const stopsAndReleases = Effect.gen(function* () {
  const { isOn, pull, release, latest, spoil } = madeUpBrake();
  const ends = (stop: number) => Effect.map(Effect.exit(release(stop, 10)), Exit.isSuccess);
  yield* pull("first");
  const first = yield* latest;
  yield* pull("second");
  const second = yield* latest;
  const late = { released: yield* ends(first), on: yield* isOn };
  const right = { released: yield* ends(second), on: yield* isOn };
  yield* pull("third");
  const third = { released: yield* ends(second), on: yield* isOn };
  yield* spoil;
  return { late, right, third, unreadable: yield* isOn };
});

export const overtakenWhileWrittenAgain = Effect.gen(function* () {
  let meanwhile = Effect.void;
  const { isOn, pull, release, latest, holdsBack } = madeUpBrake(() =>
    Effect.suspend(() => {
      const now = meanwhile;
      meanwhile = Effect.void;
      return now;
    }),
  );
  yield* pull("first");
  const first = yield* latest;
  yield* TestClock.adjust("2 days");
  const seen: Array<boolean> = [];
  meanwhile = Effect.gen(function* () {
    yield* release(first, 10);
    seen.push(yield* isOn);
    yield* pull("second");
    seen.push(yield* isOn);
  }).pipe(Effect.orDie);
  yield* holdsBack(yield* SqlClient.SqlClient);
  return { released: seen, on: yield* isOn };
}).pipe(Effect.provide(emptyDatabase()));

export const withBrake = Effect.provideServiceEffect(
  OrganizationEraseBrake,
  Effect.sync(() => madeUpBrake()),
);
