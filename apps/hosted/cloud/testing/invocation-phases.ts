import { makeDurableObjectBridge, makeWorkerBridge } from "alchemy/Cloudflare/Bridge";
import { Context, Effect, Option } from "effect";
import { AsyncLocalStorage } from "node:async_hooks";
import { invocationSummary } from "../src/implementation/invocation-summary.ts";

export interface InvocationTimes {
  readonly host: "worker" | "object";
  readonly beforeSecond: number;
  readonly afterSecond: number;
  readonly handling: number;
  readonly responds: boolean;
}

const signal = () => {
  let send = () => {};
  const sent = new Promise<void>((resolve) => {
    send = resolve;
  });
  return { send, sent };
};

export const threeInvocations = async (times: InvocationTimes) => {
  const starting = signal();
  const started = signal();
  const handlers = (expected: number) => ({ expected, reached: signal(), finish: signal() });
  let running = handlers(2);
  const handle = Effect.promise(async () => {
    const { reached, finish } = running;
    running.expected -= 1;
    if (running.expected === 0) reached.send();
    await finish.sent;
  });
  const meta = {
    stack: { name: "invocation-phases", stage: "test" },
    entrypoint: Effect.promise(async () => {
      starting.send();
      await started.sent;
      return {
        RuntimeContext: {
          exports: Effect.succeed({
            default: { fetch: () => [handle, Context.empty()] },
            Probe: {
              services: Context.empty(),
              constructor: Effect.succeed(Effect.succeed({ fetch: undefined, run: () => handle })),
            },
          }),
        },
      };
    }),
  };
  const events = {
    storage: { sql: {} },
    waitUntil: () => {},
    blockConcurrencyWhile: (run: () => unknown) => run(),
  };
  const base = class {
    readonly ctx = events;
  } as never;
  const call = ((): (() => Promise<unknown>) => {
    if (times.host === "worker") {
      const Worker = makeWorkerBridge(base, meta);
      return () => (new Worker(events, {}) as never as { fetch: () => Promise<unknown> }).fetch();
    }
    const Probe = makeDurableObjectBridge(base, meta)("Probe");
    let object: { run: () => Promise<unknown> } | undefined;
    return () => (object ??= new Probe(events, {}) as { run: () => Promise<unknown> }).run();
  })();

  let now = 0;
  const invocation = new AsyncLocalStorage<Array<{ readonly message: ReadonlyArray<unknown> }>>();
  const { log } = console;
  const clock = performance.now;
  console.log = (...message) => void invocation.getStore()?.push({ message });
  performance.now = () => now;
  try {
    const invoke = () => {
      const logs: Array<{ readonly message: ReadonlyArray<unknown> }> = [];
      return { logs, ended: invocation.run(logs, call) };
    };
    const settle = async (invocations: ReadonlyArray<ReturnType<typeof invoke>>) => {
      const ended = Promise.all(invocations.map((each) => each.ended));
      await Promise.race([running.reached.sent, ended]);
      now += times.handling;
      const unfinished = invocations.map(({ logs }) => [...logs]);
      running.finish.send();
      await ended;
      return times.responds ? invocations.map(({ logs }) => logs) : unfinished;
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
    running = handlers(1);
    const arrivesOnceRunning = invoke();
    const late = await settle([arrivesOnceRunning]);
    return await Promise.all(
      [...early, ...late].map(async (logs) => ({
        logged: logs.map(({ message }) => message[0]),
        attributes: Object.fromEntries(
          Object.entries(
            await Effect.runPromise(
              invocationSummary(Option.none(), {
                scriptName: "probe",
                eventTimestamp: null,
                cpuTime: 0,
                wallTime: 0,
                outcome: "ok",
                event: {},
                truncated: false,
                logs,
              }),
            ),
          ).filter(([name]) => name.startsWith("executor.")),
        ),
      })),
    );
  } finally {
    console.log = log;
    performance.now = clock;
  }
};
