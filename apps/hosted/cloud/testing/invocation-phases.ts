import { makeDurableObjectBridge, makeWorkerBridge } from "alchemy/Cloudflare/Bridge";
import { Context, Effect, Option } from "effect";
import { AsyncLocalStorage } from "node:async_hooks";
import { invocationSummary, recordInvocations } from "../src/implementation/invocation-summary.ts";

export interface InvocationTimes {
  readonly host: "worker" | "object" | "tail" | "scheduled" | "rpc";
  readonly beforeSecond: number;
  readonly afterSecond: number;
  readonly handling: number;
  readonly responds: boolean;
  readonly cleaning?: number;
  readonly fails?: boolean;
}

interface Run {
  readonly logged: Array<unknown>;
  cleanedUp: boolean;
}

const signal = () => {
  let send = () => {};
  const sent = new Promise<void>((resolve) => {
    send = resolve;
  });
  return { send, sent };
};

const gate = (runs: number) => {
  const reached = signal();
  const finish = signal();
  let expected = runs;
  const pass = async () => {
    expected -= 1;
    if (expected === 0) reached.send();
    await finish.sent;
  };
  return { reached, finish, pass };
};

const tailed = (logged: ReadonlyArray<unknown>) => ({
  scriptName: "probe",
  eventTimestamp: null,
  cpuTime: 0,
  wallTime: 0,
  outcome: "ok",
  event: {},
  truncated: false,
  logs: logged.map((message) => ({ message: [message] })),
});

export const threeRuns = async (times: InvocationTimes) => {
  const invocation = new AsyncLocalStorage<Run>();
  const starting = signal();
  const started = signal();
  let running = gate(2);
  let cleaning = gate(2);
  const handle = () => {
    const run = invocation.getStore();
    return Effect.gen(function* () {
      if (times.cleaning !== undefined)
        yield* Effect.addFinalizer(() =>
          Effect.promise(async () => {
            await cleaning.pass();
            if (run !== undefined) run.cleanedUp = true;
          }),
        );
      yield* Effect.promise(() => running.pass());
      if (times.fails === true) return yield* Effect.die(new Error("probe failure"));
    });
  };
  const meta = {
    stack: { name: "invocation-phases", stage: "test" },
    entrypoint: Effect.promise(async () => {
      starting.send();
      await started.sent;
      return {
        RuntimeContext: {
          shape: () => ({ work: handle }),
          exports: Effect.succeed({
            default: {
              fetch: () => [handle(), Context.empty()],
              scheduled: () => [handle(), Context.empty()],
              tail: (events: ReadonlyArray<unknown>) => [
                Effect.andThen(recordInvocations(Option.none(), events), handle()),
                Context.empty(),
              ],
            },
            Probe: {
              services: Context.empty(),
              constructor: Effect.succeed(Effect.succeed({ fetch: undefined, run: handle })),
            },
          }),
        },
      };
    }),
  };
  const background: Array<unknown> = [];
  const events = {
    storage: { sql: {} },
    waitUntil: (promise: unknown) => void background.push(promise),
    blockConcurrencyWhile: (run: () => unknown) => run(),
  };
  const base = class {
    readonly ctx = events;
  } as never;
  const call = ((): (() => Promise<unknown>) => {
    if (times.host !== "object") {
      const Worker = makeWorkerBridge(base, meta);
      const worker = () =>
        new Worker(events, {}) as never as {
          fetch: () => Promise<unknown>;
          scheduled: () => Promise<unknown>;
          work: () => Promise<unknown>;
          tail: (events: ReadonlyArray<unknown>) => Promise<unknown>;
        };
      return {
        worker: () => worker().fetch(),
        scheduled: () => worker().scheduled(),
        rpc: () => worker().work(),
        tail: () => worker().tail([tailed([])]),
      }[times.host];
    }
    const Probe = makeDurableObjectBridge(base, meta)("Probe");
    let object: { run: () => Promise<unknown> } | undefined;
    return () => (object ??= new Probe(events, {}) as { run: () => Promise<unknown> }).run();
  })();

  let now = 0;
  const { log } = console;
  const clock = performance.now;
  console.log = (message) => void invocation.getStore()?.logged.push(message);
  performance.now = () => now;
  try {
    const invoke = () => {
      const run: Run = { logged: [], cleanedUp: false };
      const rejected = invocation.run(run, call).then(
        () => false,
        () => true,
      );
      return { run, rejected };
    };
    const settle = async (invocations: ReadonlyArray<ReturnType<typeof invoke>>) => {
      const ended = Promise.all(invocations.map(({ rejected }) => rejected));
      await Promise.race([running.reached.sent, ended]);
      now += times.handling;
      const unfinished = invocations.map(({ run }) => [...run.logged]);
      running.finish.send();
      const rejected = await ended;
      await Promise.race([cleaning.reached.sent, Promise.all(background)]);
      now += times.cleaning ?? 0;
      cleaning.finish.send();
      await Promise.all(background);
      return invocations.map(({ run }, index) => ({
        logged: times.responds ? run.logged : unfinished[index]!,
        rejected: rejected[index]!,
        cleanedUp: run.cleanedUp,
      }));
    };
    const startsIsolate = invoke();
    await starting.sent;
    now += times.beforeSecond;
    const arrivesDuringStart = invoke();
    // external: Cloudflare's clock advances only between turns.
    await new Promise((resolve) => setImmediate(resolve));
    now += times.afterSecond;
    started.send();
    const early = await settle([startsIsolate, arrivesDuringStart]);
    running = gate(1);
    cleaning = gate(1);
    const arrivesOnceRunning = invoke();
    return [...early, ...(await settle([arrivesOnceRunning]))];
  } finally {
    console.log = log;
    performance.now = clock;
  }
};

export const threeInvocations = async (times: InvocationTimes) =>
  Promise.all(
    (await threeRuns(times)).map(async ({ logged }) => ({
      logged,
      attributes: Object.fromEntries(
        Object.entries(
          await Effect.runPromise(invocationSummary(Option.none(), tailed(logged))),
        ).filter(([name]) => name.startsWith("executor.")),
      ),
    })),
  );
