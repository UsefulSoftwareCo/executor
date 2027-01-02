import { Effect, Fiber, Scheduler } from "effect";
import { makeFacetSupervisor } from "../src/cloudflare.ts";

export {
  longestWaitMs,
  maxCallsInOneLife,
  maxWaitingChars,
  startsPerConfirmation,
} from "../src/contracts/call-turns.ts";

export const loopPasses = (count: number) =>
  Effect.promise(async () => {
    for (let pass = 0; pass < count; pass++)
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });

export const microtasks = (count: number) =>
  Effect.promise(async () => {
    for (let task = 0; task < count; task++) await Promise.resolve();
  });

export const arrived = <A, E, R>(calls: Effect.Effect<A, E, R>) =>
  Effect.tap(Effect.forkChild(calls), () => loopPasses(2));

export const cutOff = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Effect.forkChild(call, { startImmediately: true }), Fiber.interrupt);

export interface BusyApp {
  readonly storageFails?: boolean;
  readonly writes?: boolean;
  readonly alarmPasses?: number;
  readonly handle: (
    delivery: number,
    cancel: (delivery: number) => Effect.Effect<void>,
    announced: () => boolean,
  ) => Effect.Effect<void>;
}

export interface Delivery {
  readonly chars?: number;
  readonly identity?: string;
  readonly concurrent?: boolean;
  readonly refusable?: boolean;
  readonly write?: boolean;
  readonly yieldsAfter?: number;
}

export const busySupervisor = (app: BusyApp) =>
  Effect.gen(function* () {
    const events: Array<string> = [];
    const cancel = (delivery: number): Effect.Effect<void> =>
      Effect.suspend(() => supervisor.cancel(`${delivery}`));
    const facet = {
      invoke: (id: string) =>
        Effect.runPromise(
          Effect.sync(() => events.push(`start ${id}`)).pipe(
            Effect.andThen(app.handle(Number(id), cancel, announced)),
            Effect.as({ ok: true, value: null }),
          ),
        ),
      finish: () => Promise.resolve(),
      cancel: () => Promise.resolve(),
    };
    const stored = new Map<string, unknown>();
    const alarm = { set: false, times: 0 };
    const announced = () => alarm.set && stored.get("pending") === true;
    const failing: { changes: number; reset: boolean; read?: Effect.Effect<void> | undefined } = {
      changes: 0,
      reset: false,
    };
    const stillThere = () => {
      if (failing.reset)
        throw Object.assign(new Error("Durable Object reset because its code was updated."), {
          durableObjectReset: true,
        });
    };
    const resettable = (storage: Record<string, (...input: ReadonlyArray<never>) => unknown>) =>
      Object.fromEntries(
        Object.entries(storage).map(([method, work]) => [
          method,
          async (...input: ReadonlyArray<never>) => {
            stillThere();
            const reply = await work(...input);
            stillThere();
            return reply;
          },
        ]),
      );
    const background: Array<Promise<unknown>> = [];
    const put = (entry: string | Record<string, unknown>, value: unknown) => {
      if (typeof entry !== "string" && failing.changes-- > 0)
        return Promise.reject(new Error("Storage is busy"));
      const entries = typeof entry === "string" ? { [entry]: value } : entry;
      for (const [key, each] of Object.entries(entries)) stored.set(key, each);
      return Promise.resolve();
    };
    const supervisor = yield* makeFacetSupervisor(
      {
        id: { toString: () => "object" },
        storage: {
          sql: { exec: () => ({ toArray: () => [] }) },
          ...resettable({
            get: async (key: string) => {
              const held = failing.read ?? Effect.void;
              failing.read = undefined;
              await Effect.runPromise(held);
              return stored.get(key);
            },
            put,
            sync: async () => {
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
              events.push("confirmed");
              if (app.storageFails === true) throw new Error("Storage is gone");
            },
            setAlarm: async () => {
              for (let pass = 0; pass < (app.alarmPasses ?? 0); pass++)
                await new Promise<void>((resolve) => setTimeout(resolve, 0));
              alarm.set = true;
              alarm.times += 1;
            },
            deleteAlarm: () => {
              alarm.set = false;
              return Promise.resolve();
            },
            deleteAll: () => {
              stored.clear();
              return Promise.resolve();
            },
          }),
        },
        blockConcurrencyWhile: (work: () => Promise<unknown>) => work(),
        getWebSockets: () => [],
        facets: {
          get: () => facet,
          delete: () => {},
          abort: () => void events.push("restart"),
        },
        waitUntil: (work: Promise<unknown>) => void background.push(work),
        abort: (reason: string) => void events.push(`ended: ${reason}`),
      } as never,
      {} as never,
      () => ({}) as never,
      () => true,
    );
    const deliver = (
      delivery: number,
      {
        chars = 1,
        identity = "one",
        concurrent = true,
        refusable = true,
        write = app.writes ?? false,
        yieldsAfter = 2_048,
      }: Delivery = {},
    ) =>
      supervisor
        .invoke(
          {
            id: `${delivery}`,
            app: "app_one",
            identity,
            body: "x".repeat(chars),
            write,
            concurrent,
            headers: {},
          },
          () => Promise.reject(new Error("The facet never loads")),
          null,
          null,
          { refusable },
        )
        .pipe(
          Effect.tap(() => Effect.sync(() => events.push(`answer ${delivery}`))),
          Effect.as("answered" as const),
          Effect.catchTag("AppDatabaseError", ({ kind, ending }) =>
            Effect.succeed(ending === true ? (`${kind}, ending` as const) : kind),
          ),
          Effect.provideService(Scheduler.MaxOpsBeforeYield, yieldsAfter),
        );
    return {
      deliver,
      events,
      stored,
      alarm,
      failing,
      settled: Effect.promise(() => Promise.all(background)),
      recover: supervisor.recover,
      erase: supervisor.erase,
    };
  });
export type BusySupervisor = Effect.Success<ReturnType<typeof busySupervisor>>;
