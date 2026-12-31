import type {
  DurableObjectNamespace,
  DurableObjectState,
  Fetcher,
  WorkerLoader,
} from "@cloudflare/workers-types";
import { makeFacetSupervisor } from "@executor-js/app-data/cloudflare";
import { AppDatabaseError } from "@executor-js/app-data/contracts";
import { DurableObject } from "cloudflare:workers";
import { Cause, Effect, Exit, Option, Result, Schema, Tracer } from "effect";
import { makeAppRunner } from "../src/implementation/app-runner.ts";
import {
  dataCases,
  type DataCase,
  type DataOutcome,
  type DataReport,
  privateText,
  type RecordedSpan,
  reportMark,
} from "./data-failure-cases.ts";

type Invoke = Parameters<Effect.Success<ReturnType<typeof makeFacetSupervisor>>["invoke"]>;
interface Supervisor {
  invoke(...input: Invoke): Promise<unknown>;
  spans(): Promise<ReadonlyArray<RecordedSpan>>;
}
interface Environment {
  readonly LOADER: WorkerLoader;
  readonly DATA: DurableObjectNamespace;
}

const heldFailure = (value: unknown) => {
  if (!Result.isResult(value) || Result.isSuccess(value)) return "";
  const { failure } = value;
  return failure instanceof Error ? `${failure.message}\n${failure.stack}` : String(failure);
};

const recorder = () => {
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const recorded = (): ReadonlyArray<RecordedSpan> =>
    spans.map((span) => ({
      name: span.name,
      attributes: Object.fromEntries(span.attributes) as RecordedSpan["attributes"],
      events: JSON.stringify(span.events.map(([name, , attributes]) => [name, attributes])),
      ended:
        span.status._tag !== "Ended"
          ? ""
          : Exit.isFailure(span.status.exit)
            ? Cause.pretty(span.status.exit.cause)
            : heldFailure(span.status.exit.value),
    }));
  return { tracer, recorded };
};

const noNetwork = null as unknown as Fetcher;
const caseOf = (app: string) => dataCases[app as DataCase];

export class Data extends DurableObject<Environment> {
  readonly #recorder = recorder();
  readonly #supervisor: Promise<Effect.Success<ReturnType<typeof makeFacetSupervisor>>>;
  constructor(ctx: DurableObjectState, env: Environment) {
    super(ctx as never, env);
    this.#supervisor = Effect.runPromise(
      makeFacetSupervisor(
        ctx,
        env.LOADER,
        () => noNetwork,
        () => true,
        true,
      ),
    );
  }
  async invoke(...input: Invoke) {
    const { release } = caseOf(input[0].app);
    if (release === "older") throw new AppDatabaseError({ reason: "storage" });
    if (release === "later")
      throw Object.assign(new AppDatabaseError({ reason: "storage" }), { kind: privateText });
    return Effect.runPromise(
      (await this.#supervisor)
        .invoke(...input)
        .pipe(Effect.withSpan("runtime.app.data.invoke"), Effect.withTracer(this.#recorder.tracer)),
    );
  }
  async alarm() {
    await Effect.runPromise((await this.#supervisor).recover);
  }
  async spans() {
    return this.#recorder.recorded();
  }
}

const outcome = (env: Environment, app: DataCase) =>
  Effect.gen(function* () {
    const { tracer, recorded } = recorder();
    const supervisor = env.DATA.getByName(app) as unknown as Supervisor;
    const crossed: { read?: string } = {};
    const runner = makeAppRunner({
      loader: env.LOADER,
      outbound: () => noNetwork,
      credentialKey: Effect.die("no credentials in this test"),
      waitUntil: (task) => void task.catch(() => undefined),
      data: () => ({
        invoke: (...input) =>
          Effect.tryPromise({
            try: () => supervisor.invoke(...input),
            catch: (cause) => cause,
          }).pipe(
            Effect.tapError((cause) =>
              Effect.sync(() => {
                crossed.read = Option.match(Schema.decodeUnknownOption(AppDatabaseError)(cause), {
                  onNone: () => "unreadable",
                  onSome: (read) => JSON.stringify(Schema.encodeSync(AppDatabaseError)(read)),
                });
              }),
            ),
          ),
        cancel: () => Effect.void,
        cache: () => Effect.succeed(null),
      }),
    });
    const exit = yield* runner
      .invoke(
        {
          app,
          build: `bld_${app}`,
          database: true,
          command: { operation: "call", tool: "list", input: {} },
          accounts: { app: {}, user: {} },
          headers: {},
        },
        {
          load: async () => ({
            mainModule: "main.js",
            modules: {
              "main.js": caseOf(app).code,
              "apps/storage/facet": { js: "export const facetStorage = (storage) => storage;" },
            },
            protocol: 14,
          }),
          elicit: null,
          controls: null,
        },
      )
      .pipe(Effect.withSpan("runtime.app.invoke"), Effect.withTracer(tracer), Effect.exit);
    return {
      app,
      answered: Exit.isSuccess(exit),
      caller: Exit.isFailure(exit)
        ? JSON.stringify(Cause.findErrorOption(exit.cause).pipe(Option.getOrNull))
        : "",
      olderRunnerReads: crossed.read ?? "",
      runner: recorded(),
      supervisor: yield* Effect.promise(() => supervisor.spans()),
    } satisfies DataOutcome;
  });

export default {
  async test(_: unknown, env: Environment) {
    const print = console.log;
    const logged: Array<string> = [];
    for (const level of ["debug", "info", "log", "warn", "error"] as const)
      console[level] = (...values: ReadonlyArray<unknown>) =>
        logged.push(values.map(String).join(" "));
    await Effect.runPromise(Effect.logWarning("logs are read"));
    const outcomes = await Effect.runPromise(
      Effect.forEach(Object.keys(dataCases) as ReadonlyArray<DataCase>, (app) => outcome(env, app)),
    );
    print(`${reportMark}${JSON.stringify({ outcomes, logged } satisfies DataReport)}`);
  },
};
