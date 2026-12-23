import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { accountCallsAtOnce, heldAccountCalls, shortLine } from "../testing/account-calls.ts";
import { statelessHostWith } from "../testing/stateless-host.ts";
import declarations from "./account-call-burst.verifies.ts";

const BURST = 300;

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

tests(declarations, {
  "one-app-queues-behind-itself": property(
    {},
    () =>
      Effect.gen(function* () {
        const calls = heldAccountCalls();
        const host = yield* statelessHostWith(calls.capabilities);
        const neighbour = yield* promise(() => host.neighbour());
        calls.hold(host.app);
        const burst = host.call("GET", `/accounts?count=${BURST}`);
        yield* Effect.addFinalizer(() => {
          calls.open();
          return promise(() => burst.catch(() => undefined));
        });
        yield* promise(() => calls.full);
        const others = yield* promise(() => neighbour.call("GET", "/accounts?count=20"));
        expect(others, host.output()).toMatchObject({ status: 200, text: '{"ok":20}' });
        expect(calls.running()).toBe(accountCallsAtOnce);
        calls.open();
        expect(yield* promise(() => burst)).toMatchObject({
          status: 200,
          text: `{"ok":${BURST}}`,
        });
        expect(calls.most()).toBe(accountCallsAtOnce);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "a-check-ends-with-the-check": property(
    {},
    () =>
      Effect.gen(function* () {
        const calls = heldAccountCalls();
        const host = yield* statelessHostWith(calls.capabilities);
        yield* promise(() => host.profile("left-waiting"));
        yield* promise(() => host.call("GET", "/accounts?count=1"));
        calls.hold(host.app);
        const burst = host.call("GET", `/accounts?count=${BURST}`);
        yield* Effect.addFinalizer(() => {
          calls.open();
          return promise(() => burst.catch(() => undefined));
        });
        yield* promise(() => calls.full);
        const before = calls.checking().length;
        yield* promise(() => host.profile("left-waiting"));
        expect(calls.checking().length, host.output()).toBe(before);
        calls.open();
        yield* promise(() => burst);
        yield* promise(() => host.call("GET", "/accounts?count=20"));
        expect(calls.checking().slice(before)).toEqual([false]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "places-come-back": property(
    {},
    () =>
      Effect.gen(function* () {
        const { line, pause } = shortLine({ waitMs: 50, holdMs: 1_000 });
        const enter = promise(() => line.enter());
        const abandoned = yield* enter;
        expect(abandoned).toBeDefined();
        expect(yield* enter).toBeUndefined();
        yield* promise(() => pause(1_100));
        const next = yield* enter;
        expect(next).toBeDefined();
        abandoned?.();
        expect(yield* enter).toBeUndefined();
        const waiting = line.enter();
        next?.();
        next?.();
        expect(yield* promise(() => waiting)).toBeDefined();
        expect(yield* enter).toBeUndefined();
      }),
    { runs: 1 },
  ),
});
