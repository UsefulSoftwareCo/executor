import { Clock, Context, Duration, Effect, Fiber, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { TestClock } from "effect/testing";
import {
  ClockHang,
  ClockMisuse,
  hangAfter,
  leftoverAfter,
  quietAfter,
  requestHeader,
  type ClockControl,
  type PendingSleep,
} from "../contracts/clock.ts";
import { productFrames } from "./call-site.ts";

interface Sleeper extends PendingSleep {
  readonly seq: number;
  readonly fiber: Fiber.Fiber<unknown, unknown>;
}

interface InFlight {
  readonly label: string;
}

export interface ControlledClock extends ClockControl {
  readonly clock: Clock.Clock;
  readonly track: (label: string) => Effect.Effect<{
    readonly id: string;
    readonly done: Effect.Effect<void>;
    readonly givenUp: Effect.Effect<void>;
  }>;
  readonly release: Effect.Effect<void, ClockMisuse>;
}

interface LeftoverLimits {
  readonly leftover?: Duration.Duration;
  readonly quiet?: Duration.Duration;
}

const isTestClock = (clock: Clock.Clock): clock is TestClock.TestClock =>
  "adjust" in clock && "setTime" in clock;

const requestOf = (fiber: Fiber.Fiber<unknown, unknown>) =>
  Option.match(Context.getOption(fiber.context, HttpServerRequest.HttpServerRequest), {
    onNone: () => undefined,
    onSome: (request) => {
      const header = request.headers[requestHeader];
      return typeof header === "string" ? header : undefined;
    },
  });

const describe = (sleeper: PendingSleep, t0: number) =>
  `  sleep ${sleeper.millis} ms due at +${sleeper.deadline - t0} ms${
    sleeper.request === undefined ? "" : ` for request ${sleeper.request}`
  } from ${sleeper.site}`;

export const makeControlledClock = (
  t0: number,
  { leftover = leftoverAfter, quiet: quietFor = quietAfter }: LeftoverLimits = {},
) =>
  Effect.gen(function* () {
    const ambient = yield* Effect.clockWith(Effect.succeed);
    if (!isTestClock(ambient))
      return yield* new ClockMisuse({
        reason:
          "The controlled clock needs the test's TestClock. Run the test with it.effect from @effect/vitest, never it.live.",
        detail: [],
      });
    const test = ambient;
    yield* test.setTime(t0);
    const pending = new Map<number, Sleeper>();
    const exited = new WeakSet<Fiber.Fiber<unknown, unknown>>();
    const observed = new WeakSet<Fiber.Fiber<unknown, unknown>>();
    const inFlight = new Map<string, InFlight>();
    const answered = new Set<string>();
    const listeners = new Set<() => void>();
    const counters = { seq: 0, requests: 0, advanced: false, lastWaitEnded: -Infinity };
    const notify = () => {
      for (const listener of Array.from(listeners)) listener();
    };
    const observe = (fiber: Fiber.Fiber<unknown, unknown>) => {
      if (observed.has(fiber)) return;
      observed.add(fiber);
      fiber.addObserver(() => {
        exited.add(fiber);
        notify();
      });
    };
    const snapshot = () =>
      [...pending.values()]
        .sort((left, right) => left.deadline - right.deadline || left.seq - right.seq)
        .map((sleeper) => describe(sleeper, t0));
    const waitUntil = (
      waitingFor: string,
      ready: () => boolean,
      detail: () => ReadonlyArray<string>,
    ) =>
      Effect.callback<void, ClockHang>((resume) => {
        if (ready()) return resume(Effect.void);
        const check = () => {
          if (!ready()) return;
          listeners.delete(check);
          clearTimeout(hang);
          resume(Effect.void);
        };
        const hang = setTimeout(() => {
          listeners.delete(check);
          resume(Effect.fail(new ClockHang({ waitingFor, detail: detail() })));
        }, Duration.toMillis(hangAfter));
        hang.unref();
        listeners.add(check);
        return Effect.sync(() => {
          listeners.delete(check);
          clearTimeout(hang);
        });
      });
    const clock: Clock.Clock = {
      ...test,
      sleep: (duration) =>
        Effect.withFiber((fiber) => {
          const millis = Duration.toMillis(duration);
          if (!(millis > 0)) return test.sleep(duration);
          const sleeper: Sleeper = {
            seq: ++counters.seq,
            fiber,
            deadline: test.currentTimeMillisUnsafe() + millis,
            millis,
            request: requestOf(fiber),
            site: productFrames(new Error().stack).at(0) ?? "an unknown call site",
          };
          observe(fiber);
          return Effect.suspend(() => {
            pending.set(sleeper.seq, sleeper);
            notify();
            return test.sleep(duration);
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                pending.delete(sleeper.seq);
                if (sleeper.request !== undefined) counters.lastWaitEnded = performance.now();
                notify();
              }),
            ),
          );
        }),
    };
    const requestsParked = () =>
      [...inFlight.keys()].every((id) =>
        [...pending.values()].some((sleeper) => sleeper.request === id),
      );
    const settledAfter = (woken: ReadonlyArray<Sleeper>) => () =>
      woken.every(
        (sleeper) =>
          exited.has(sleeper.fiber) ||
          [...pending.values()].some(
            (next) => next.fiber === sleeper.fiber && next.seq > sleeper.seq,
          ),
      );
    const inFlightDetail = () => [
      ...[...inFlight].map(([id, request]) => `  request ${id} ${request.label} is in flight`),
      ...snapshot(),
    ];
    const advance = (input: Duration.Input) =>
      Effect.gen(function* () {
        counters.advanced = true;
        const target =
          test.currentTimeMillisUnsafe() + Duration.toMillis(Duration.fromInputUnsafe(input));
        while (true) {
          yield* waitUntil(
            "every in-flight request to finish or wait on the clock",
            requestsParked,
            inFlightDetail,
          );
          const due = [...pending.values()].filter((sleeper) => sleeper.deadline <= target);
          if (due.length === 0) break;
          const next = Math.min(...due.map((sleeper) => sleeper.deadline));
          const woken = due.filter((sleeper) => sleeper.deadline === next);
          yield* test.setTime(next);
          yield* waitUntil(
            "each fiber woken by the clock to sleep again or finish",
            settledAfter(woken),
            () => woken.map((sleeper) => describe(sleeper, t0)),
          );
        }
        yield* test.setTime(target);
      });
    const track = (label: string) =>
      Effect.sync(() => {
        const id = `r${++counters.requests}`;
        inFlight.set(id, { label });
        notify();
        return {
          id,
          done: Effect.sync(() => {
            answered.add(id);
            inFlight.delete(id);
            notify();
          }),
          givenUp: Effect.sync(() => {
            inFlight.delete(id);
            notify();
          }),
        };
      });
    const left = () => [...pending.values()].filter((sleeper) => sleeper.request !== undefined);
    const unanswered = () =>
      left().some(({ request }) => request === undefined || !answered.has(request));
    const leftWorkToFinish = Effect.callback<void>((resume) => {
      const quiet: { timer?: ReturnType<typeof setTimeout> } = {};
      const stop = () => {
        listeners.delete(check);
        clearTimeout(quiet.timer);
        clearTimeout(limit);
      };
      const finish = () => {
        stop();
        resume(Effect.void);
      };
      const limit = setTimeout(finish, Duration.toMillis(leftover));
      const check = () => {
        clearTimeout(quiet.timer);
        if (unanswered()) return finish();
        if (left().length === 0) quiet.timer = setTimeout(finish, Duration.toMillis(quietFor));
      };
      listeners.add(check);
      check();
      return Effect.sync(stop);
    });
    const release = Effect.gen(function* () {
      const justEnded = performance.now() - counters.lastWaitEnded < Duration.toMillis(quietFor);
      if (left().length > 0 || justEnded) yield* leftWorkToFinish;
      const stuck = left();
      yield* Effect.forEach(stuck, (sleeper) => Fiber.interrupt(sleeper.fiber), { discard: true });
      if (stuck.length === 0) return;
      return yield* new ClockMisuse({
        reason: counters.advanced
          ? "Requests were still waiting on the controlled clock when the host closed. Advance the clock far enough for them to finish, and await them."
          : "A request waited on the controlled clock, but the test never advanced it. Advance the clock with host.clock.advance, or the behavior under test is not the one asserted.",
        detail: stuck.map((sleeper) => describe(sleeper, t0)),
      });
    });
    const control: ControlledClock = {
      t0,
      clock,
      now: Effect.sync(() => test.currentTimeMillisUnsafe()),
      advance,
      fork: (work) =>
        Effect.gen(function* () {
          const before = counters.requests;
          const fiber = yield* Effect.forkChild(work);
          observe(fiber);
          yield* waitUntil(
            "forked work to send its request or finish",
            () => counters.requests > before || exited.has(fiber),
            inFlightDetail,
          );
          return fiber;
        }),
      sleeping: (input, count = 1) => {
        const millis = Duration.toMillis(Duration.fromInputUnsafe(input));
        return waitUntil(
          `${count} sleep(s) of ${millis} ms to be registered`,
          () =>
            [...pending.values()].filter((sleeper) => sleeper.millis === millis).length >= count,
          snapshot,
        );
      },
      settle: waitUntil(
        "every in-flight request to finish or wait on the clock",
        requestsParked,
        inFlightDetail,
      ),
      pending: Effect.sync(() =>
        [...pending.values()].map(({ deadline, millis, request, site }) => ({
          deadline,
          millis,
          request,
          site,
        })),
      ),
      track,
      release,
    };
    return control;
  });
