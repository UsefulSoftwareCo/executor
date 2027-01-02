import { erasesNow } from "@executor-js/hosted-server";
import { recordAs } from "@executor-js/utils/recorded-message";
import { Cause, Clock, Duration, Effect, Schema } from "effect";
import type { SqlClient } from "effect/sql";
import { reportCloudFailure } from "./error-reporting.ts";

const stops = "brake/stop";
const releases = "brake/release";

export const usualErasesPerHour = 10;
const mostDueAtOnce = 50;

const Stop = Schema.Struct({ written: Schema.Int, reason: Schema.String });
const Release = Schema.Struct({ at: Schema.Int, written: Schema.Int, upTo: Schema.Int });
const SavedStop = Schema.fromJsonString(Stop);
const SavedRelease = Schema.fromJsonString(Release);

class EraseStoppedItself extends Schema.TaggedError<EraseStoppedItself>()("EraseStoppedItself", {
  reason: Schema.String,
}) {
  override get message() {
    return `Erasing deleted organizations stopped by itself: ${this.reason}`;
  }
}

export class AnotherEraseStop extends Schema.TaggedError<AnotherEraseStop>()("AnotherEraseStop", {
  asked: Schema.Int,
}) {}

const day = Duration.toMillis("1 day");

// external: each stop and each release is a record of its own, so writing one again never brings back what a newer one replaced.
export const eraseBrake = <E>(store: {
  readonly list: (folder: string) => Effect.Effect<ReadonlyArray<{ readonly key: string }>, E>;
  readonly read: (key: string) => Effect.Effect<string | null, E>;
  readonly write: (key: string, text: string) => Effect.Effect<void, E>;
}) => {
  const saveStop = (stop: number, saved: typeof Stop.Type) =>
    Effect.flatMap(Schema.encodeEffect(SavedStop)(saved).pipe(Effect.orDie), (text) =>
      store.write(`${stops}/${stop}`, text),
    );
  const saveRelease = (stop: number, saved: typeof Release.Type) =>
    Effect.flatMap(Schema.encodeEffect(SavedRelease)(saved).pipe(Effect.orDie), (text) =>
      store.write(`${releases}/${stop}`, text),
    );
  const readStop = (stop: number) =>
    Effect.flatMap(store.read(`${stops}/${stop}`), (text) =>
      Schema.decodeUnknownEffect(SavedStop)(text).pipe(
        Effect.orElseSucceed(() => ({ written: 0, reason: "its record can't be read" })),
      ),
    );
  const readRelease = (stop: number) =>
    Effect.flatMap(store.read(`${releases}/${stop}`), (text) =>
      Schema.decodeUnknownEffect(SavedRelease)(text).pipe(
        Effect.orElseSucceed(() => ({ at: 0, written: 0, upTo: 0 })),
      ),
    );
  const read = Effect.map(store.list("brake"), (records) => {
    const latest = (folder: string) =>
      records.reduce(
        (last, { key }) =>
          key.startsWith(`${folder}/`)
            ? Math.max(last, Number(key.slice(folder.length + 1)) || 0)
            : last,
        0,
      );
    const stop = latest(stops);
    const release = latest(releases);
    return { on: stop > release, stop, release };
  });
  const isOn = Effect.map(read, ({ on }) => on);

  const pull = (reason: string) =>
    Effect.gen(function* () {
      const stopped = new EraseStoppedItself({ reason });
      yield* Effect.logError(stopped.message);
      yield* reportCloudFailure(Cause.fail(recordAs(stopped, stopped.message)));
      const { stop, release } = yield* read.pipe(
        Effect.orElseSucceed(() => ({ stop: 0, release: 0 })),
      );
      const now = yield* Clock.currentTimeMillis;
      yield* saveStop(Math.max(now, stop + 1, release + 1), { written: now, reason });
    });

  const check = (sql: SqlClient.SqlClient) =>
    Effect.gen(function* () {
      const { on, stop, release } = yield* read;
      const now = yield* Clock.currentTimeMillis;
      // external: what is kept beside these records expires after 30 days, so the one that counts is written again each day.
      if (on) {
        yield* Effect.annotateCurrentSpan("executor.removal.brake_stop", stop);
        const saved = yield* readStop(stop);
        if (saved.written < now - day) yield* saveStop(stop, { ...saved, written: now });
        return { stopped: true, usual: 0 };
      }
      const released = release === 0 ? null : yield* readRelease(release);
      if (released !== null && released.written < now - day)
        yield* saveRelease(release, { ...released, written: now });
      const upTo = released !== null && released.at > now - day ? released.upTo : 0;
      const usual = Math.max(usualErasesPerHour, upTo);
      const atOnce = Math.max(mostDueAtOnce, upTo);
      const { begun, due } = yield* erasesNow(sql);
      if (begun <= usual && due <= atOnce) return { stopped: false, usual };
      yield* pull(
        begun > usual
          ? `${begun} fell into one hour, more than ${usual}`
          : `${due} are due at once, more than ${atOnce}`,
      );
      return { stopped: true, usual };
    });
  const holdsBack = (sql: SqlClient.SqlClient) => Effect.map(check(sql), ({ stopped }) => stopped);

  const release = (stop: number, upTo: number) =>
    Effect.gen(function* () {
      const latest = yield* read;
      if (!latest.on || latest.stop !== stop) return yield* new AnotherEraseStop({ asked: stop });
      const at = yield* Clock.currentTimeMillis;
      yield* saveRelease(stop, { at, written: at, upTo });
    });

  return { isOn, pull, check, holdsBack, release };
};
export type EraseBrake = ReturnType<typeof eraseBrake<unknown>>;
