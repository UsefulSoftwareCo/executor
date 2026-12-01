import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  Context,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Schedule,
  Schema,
  Scope,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createServer } from "node:net";
type Result<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: { readonly reason: string; readonly message: string } };
type RunRef =
  | { readonly kind: "workflow"; readonly workflow: string; readonly executionId: string }
  | { readonly kind: "scheduled"; readonly job: string; readonly slot: string };
interface RunControlResult {
  readonly run: RunRef;
  readonly action: string;
}
interface RunUpdate {
  readonly run: RunRef;
  readonly status: string;
  readonly payload?: unknown;
  readonly error?: unknown;
}
interface StepAttempt {
  readonly run: { readonly workflow: string; readonly executionId: string };
  readonly step: string;
  readonly attempt: number;
  readonly status: string;
  readonly replayed: boolean;
}

const packageDir = "packages/apps-next";
const workerdBin = `${packageDir}/node_modules/.bin/workerd`;

const freePort = Effect.callback<number>((resume) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resume(Effect.succeed(port)));
  });
});

const Prepared = Schema.Struct({ config: Schema.String });

class Fixture extends Context.Service<Fixture, { readonly origin: string }>()(
  "e2e/apps-next-records/Fixture",
) {
  static readonly layer = Layer.effect(
    Fixture,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const client = yield* HttpClient.HttpClient;
      const directory = yield* fs.makeTempDirectory({ prefix: "apps-next-records-" });
      const port = yield* freePort;
      const origin = `http://127.0.0.1:${port}`;
      const output = yield* spawner.string(
        ChildProcess.make("node", [
          `${packageDir}/testing/prepare.ts`,
          directory,
          String(port),
          `${packageDir}/testing/records`,
        ]),
      );
      const prepared = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Prepared))(
        output.trim().split("\n").at(-1),
      );
      const scope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
      const workerd = yield* spawner
        .spawn(
          ChildProcess.make("sh", [
            "-c",
            `exec "$0" serve "$1" --experimental >> "$2/workerd.log" 2>&1`,
            workerdBin,
            prepared.config,
            directory,
          ]),
        )
        .pipe(Scope.provide(scope), Effect.orDie);
      const logTail = fs.readFileString(`${directory}/workerd.log`).pipe(
        Effect.map((text) => text.split("\n").slice(-40).join("\n")),
        Effect.orElseSucceed(() => "(no workerd.log)"),
      );
      const listening = client.execute(HttpClientRequest.get(`${origin}/__host/state`)).pipe(
        Effect.flatMap((response) =>
          response.status === 200 ? Effect.void : Effect.fail("not ready"),
        ),
        Effect.timeout("1 second"),
        Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 300 }),
        Effect.timeout("60 seconds"),
        Effect.flatMap(() => Effect.void),
        Effect.catch(() =>
          Effect.flatMap(logTail, (tail) =>
            Effect.die(`workerd did not answer on ${origin} within 60 s. Its log:\n${tail}`),
          ),
        ),
      );
      const died = workerd.exitCode.pipe(
        Effect.orDie,
        Effect.flatMap((code) =>
          Effect.flatMap(logTail, (tail) =>
            Effect.die(`workerd exited with code ${code} before it answered. Its log:\n${tail}`),
          ),
        ),
      );
      yield* Effect.raceFirst(listening, died);
      yield* client.execute(HttpClientRequest.get(`${origin}/__host/migrate`)).pipe(Effect.orDie);
      return { origin };
    }),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

const send = <A>(method: "GET" | "POST", path: string, body?: unknown) =>
  Effect.gen(function* () {
    const { origin } = yield* Fixture;
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.make(method)(`${origin}${path}`).pipe(
      body === undefined
        ? (r) => r
        : HttpClientRequest.bodyText(JSON.stringify(body), "application/json"),
    );
    const response = yield* client.execute(request);
    return (yield* response.json) as A;
  }).pipe(Effect.orDie);

interface Taken {
  readonly runs: ReadonlyArray<RunUpdate>;
  readonly steps: ReadonlyArray<StepAttempt>;
  readonly dropped: number;
}
interface Call {
  readonly key: string;
  readonly at: number;
}

const seen = { runs: [] as Array<RunUpdate>, steps: [] as Array<StepAttempt> };
const take = Effect.tap(send<Taken>("POST", "/__records/take"), (batch) =>
  Effect.sync(() => {
    seen.runs.push(...batch.runs);
    seen.steps.push(...batch.steps);
  }),
);
const flag = (name: string, value: "on" | "off") =>
  send("POST", "/__records/flag", { name, value });
const start = (workflow: string, id: string) =>
  Effect.map(
    send<{ readonly executionId: string }>("POST", "/__records/start", { workflow, id }),
    (r) => r.executionId,
  );
const poll = (workflow: string, executionId: string) =>
  send<string>("POST", "/__records/poll", { workflow, executionId });
const calls = send<ReadonlyArray<Call>>("GET", "/__records/calls");
const countCalls = (prefix: string) =>
  Effect.map(calls, (all) => all.filter((call) => call.key.startsWith(prefix)).length);
const control = (action: "cancel" | "rerun", body: unknown) =>
  send<Result<RunControlResult>>("POST", `/__records/${action}`, body);
const runJob = (name: string) =>
  send<Result<RunControlResult>>("POST", "/__records/run-job", { name });
const wf = (workflow: string, executionId: string) => ({
  kind: "workflow" as const,
  workflow,
  executionId,
});

const statuses = (workflow: string, executionId: string) =>
  seen.runs
    .filter(
      (update) =>
        update.run.kind === "workflow" &&
        update.run.workflow === workflow &&
        update.run.executionId === executionId,
    )
    .map((update) => update.status);
const stepsOf = (workflow: string, executionId: string) =>
  seen.steps
    .filter((step) => step.run.workflow === workflow && step.run.executionId === executionId)
    .map(
      (step) => `${step.step}#${step.attempt}:${step.status}${step.replayed ? ":replayed" : ""}`,
    );

const eventually = <A, E, R>(check: Effect.Effect<A, E, R>, times = 60) =>
  check.pipe(Effect.retry({ schedule: Schedule.spaced("200 millis"), times }));

// external: a scheduled slot comes due on the wall clock and the engine retries it with backoff, so on a loaded machine its wait is bounded by time, not by a count of checks that each slow down.
const eventuallyWithin = <A, E, R>(check: Effect.Effect<A, E, R>, duration: Duration.Input) =>
  check.pipe(
    Effect.retry({ schedule: Schedule.spaced("200 millis").pipe(Schedule.upTo({ duration })) }),
  );

layer(Fixture.layer, { excludeTestServices: true, timeout: "180 seconds" })(
  "run records, cancel and run again on workerd",
  (it) => {
    it.effect("records runs and real step attempts for each kind of failing workflow", () =>
      Effect.gen(function* () {
        yield* flag("keepalive:on", "on");
        const ids: Record<string, string> = {};
        for (const name of ["Retrying", "RetryingSuspends", "Suspends", "Plain"])
          ids[name] = yield* start(name, name);
        yield* eventually(
          Effect.flatMap(take, () =>
            ["Retrying", "RetryingSuspends", "Suspends", "Plain"].every((name) => {
              const all = statuses(name, ids[name] ?? "");
              return all.includes("failed") || all.includes("suspended");
            })
              ? Effect.void
              : Effect.fail("not yet"),
          ),
        );
        expect(statuses("Retrying", ids.Retrying ?? "")).toEqual(["running", "failed"]);
        expect(statuses("Plain", ids.Plain ?? "")).toEqual(["running", "failed"]);
        expect(statuses("RetryingSuspends", ids.RetryingSuspends ?? "")).toEqual([
          "running",
          "suspended",
        ]);
        expect(statuses("Suspends", ids.Suspends ?? "")).toEqual(["running", "suspended"]);
        expect(stepsOf("Retrying", ids.Retrying ?? "")).toEqual([
          "gather#1:error",
          "gather#2:error",
          "gather#3:error",
        ]);
        expect(stepsOf("Suspends", ids.Suspends ?? "")).toEqual(["gather#1:error"]);
        const failedSpans = (yield* send<{
          readonly telemetry: {
            readonly failedSpans: ReadonlyArray<{
              readonly name: string;
              readonly type: unknown;
              readonly message: unknown;
            }>;
          };
        }>("GET", "/__host/state")).telemetry.failedSpans;
        expect(failedSpans, "a failed step's span says why it failed").toContainEqual({
          name: "gather",
          type: "StepError",
          message: 'Expected string at ["items"][1]["body"]',
        });
        const first = seen.runs.find(
          (update) => update.run.kind === "workflow" && update.run.executionId === ids.Plain,
        );
        expect(first).toMatchObject({ status: "running", payload: { id: "Plain" } });
        const failed = seen.runs.find(
          (update) =>
            update.run.kind === "workflow" &&
            update.run.executionId === ids.Plain &&
            update.status === "failed",
        );
        expect(failed?.error).toMatchObject({
          tag: "StepError",
          message: 'Expected string at ["items"][1]["body"]',
          detail: { step: "gather" },
        });
        expect(yield* countCalls("Retrying:")).toBe(3);

        yield* flag("fixed", "on");
        for (const name of ["Retrying", "RetryingSuspends", "Suspends", "Plain"]) {
          const answer = yield* control("rerun", wf(name, ids[name] ?? ""));
          expect(answer).toEqual({
            ok: true,
            value: { run: wf(name, ids[name] ?? ""), action: "restarted" },
          });
        }
        for (const name of ["Retrying", "RetryingSuspends", "Suspends", "Plain"]) {
          yield* eventually(
            Effect.flatMap(poll(name, ids[name] ?? ""), (result) =>
              result === "Complete:Success" ? Effect.void : Effect.fail(result),
            ),
          );
        }
        yield* take;
        expect(yield* countCalls("Retrying:")).toBe(4);
        expect(yield* countCalls("RetryingSuspends:")).toBe(4);
        expect(statuses("Retrying", ids.Retrying ?? "").slice(-2)).toEqual([
          "running",
          "completed",
        ]);
        expect(stepsOf("Retrying", ids.Retrying ?? "").at(-1)).toBe("gather#1:ok");
        const again = yield* control("rerun", wf("Retrying", ids.Retrying ?? ""));
        expect(again.ok).toBe(true);
      }),
    );

    it.effect(
      "caps the runtime's buffer of log lines, keeping the newest, and counts what it dropped",
      () =>
        Effect.gen(function* () {
          yield* send("POST", "/__records/chatty");
          yield* send("GET", "/__host/settle");
          const state = yield* send<{
            readonly telemetry: {
              readonly dropped: number;
              readonly logs: ReadonlyArray<{ readonly message: string }>;
            };
          }>("GET", "/__host/state");
          const kept = state.telemetry.logs.filter((log) =>
            log.message.startsWith("chatty "),
          ).length;
          expect(kept).toBeLessThanOrEqual(2_000);
          expect(kept).toBeGreaterThan(0);
          expect(state.telemetry.dropped).toBeGreaterThanOrEqual(2_500 - kept);
          const chatty = state.telemetry.logs
            .map((log) => log.message)
            .filter((m) => m.startsWith("chatty "));
          expect(chatty.at(-1), "the end of the burst is kept").toBe("chatty 2499");
          expect(chatty).not.toContain("chatty 0");
        }),
    );

    it.effect("tells a replayed step from a real one after a durable sleep", () =>
      Effect.gen(function* () {
        const id = yield* start("Napper", "n1");
        yield* eventually(
          Effect.flatMap(poll("Napper", id), (result) =>
            result === "Complete:Success" ? Effect.void : Effect.fail(result),
          ),
        );
        yield* take;
        expect(statuses("Napper", id)).toEqual(["running", "sleeping", "running", "completed"]);
        expect(stepsOf("Napper", id)).toEqual(["first#1:ok", "first#1:ok:replayed", "second#1:ok"]);
        expect(yield* countCalls("Napper:n1:first")).toBe(1);
      }),
    );

    it.effect(
      "cancels a sleeping workflow, and the clock's entity is where the recorder forgets it",
      () =>
        Effect.gen(function* () {
          const id = yield* start("Sleeper", "s1");
          yield* eventually(
            Effect.flatMap(take, () =>
              statuses("Sleeper", id).includes("sleeping")
                ? Effect.void
                : Effect.fail("not asleep"),
            ),
          );
          const clock = yield* send<{ readonly entityType: string; readonly messages: number }>(
            "POST",
            "/__records/clock-messages",
            { executionId: id },
          );
          expect(clock).toEqual({ entityType: "Workflow/-/DurableClock", messages: 1 });
          expect(yield* control("rerun", wf("Sleeper", id))).toMatchObject({
            ok: false,
            error: { reason: "RunNotEnded" },
          });
          expect(yield* control("cancel", wf("Sleeper", id))).toEqual({
            ok: true,
            value: { run: wf("Sleeper", id), action: "cancelled" },
          });
          yield* eventually(
            Effect.flatMap(poll("Sleeper", id), (result) =>
              result === "Complete:Failure" ? Effect.void : Effect.fail(result),
            ),
          );
          yield* Effect.sleep("1 second");
          yield* take;
          expect(statuses("Sleeper", id)).toEqual([
            "running",
            "sleeping",
            "cancelling",
            "cancelled",
          ]);
          expect(yield* countCalls("Sleeper:s1:after")).toBe(0);
          expect(yield* control("cancel", wf("Sleeper", id))).toMatchObject({
            ok: false,
            error: { reason: "RunEnded" },
          });
          expect(yield* control("rerun", wf("Nope", id))).toMatchObject({
            ok: false,
            error: { reason: "UnknownWorkflow" },
          });
        }),
    );

    it.effect(
      "keeps a sent cancel across the app being let go, and records the end Effect stored",
      () =>
        Effect.gen(function* () {
          const id = yield* start("Sleeper", "s2");
          yield* eventually(
            Effect.flatMap(take, () =>
              statuses("Sleeper", id).includes("sleeping")
                ? Effect.void
                : Effect.fail("not asleep"),
            ),
          );
          expect(yield* control("cancel", wf("Sleeper", id))).toMatchObject({ ok: true });
          yield* send("POST", "/__host/evict");
          yield* eventually(
            Effect.flatMap(take, () =>
              statuses("Sleeper", id).includes("cancelled")
                ? Effect.void
                : Effect.fail(statuses("Sleeper", id).join(",")),
            ),
          );
          const after = statuses("Sleeper", id);
          expect(after.slice(after.indexOf("cancelling"))).toEqual(["cancelling", "cancelled"]);
          expect(yield* poll("Sleeper", id)).toBe("Complete:Failure");
          expect(yield* countCalls("Sleeper:s2:after")).toBe(0);
        }),
    );

    it.effect(
      "records every attempt of a failing scheduled slot, and a cancel lets the job's later slots run",
      () =>
        Effect.gen(function* () {
          yield* flag("serial:on", "on");
          yield* flag("serial:fail", "on");
          const slotsTried = Effect.map(
            calls,
            (all) =>
              new Set(all.filter((call) => call.key.startsWith("serial:")).map((call) => call.key)),
          );
          yield* eventuallyWithin(
            Effect.flatMap(calls, (all) =>
              all.filter((call) => call.key.startsWith("serial:")).length >= 3
                ? Effect.void
                : Effect.fail("not yet"),
            ),
            "60 seconds",
          );
          const stuck = yield* slotsTried;
          expect(stuck.size).toBe(1);
          yield* take;
          const slot = [...stuck][0]?.slice("serial:".length) ?? "";
          const attempts = seen.runs.filter(
            (update) =>
              update.run.kind === "scheduled" &&
              update.run.job === "serial" &&
              update.run.slot === slot,
          );
          expect(
            attempts.filter((update) => update.status === "running").length,
          ).toBeGreaterThanOrEqual(3);
          expect(attempts.filter((update) => update.status === "retrying")[0]?.error).toMatchObject(
            { message: "serial failed on purpose" },
          );

          const cancelled = yield* control("cancel", { kind: "scheduled", job: "serial", slot });
          expect(cancelled).toEqual({
            ok: true,
            value: { run: { kind: "scheduled", job: "serial", slot }, action: "cancelled" },
          });
          yield* flag("serial:fail", "off");
          yield* eventuallyWithin(
            Effect.flatMap(slotsTried, (tried) =>
              tried.size >= 3 ? Effect.void : Effect.fail(tried.size),
            ),
            "60 seconds",
          );
          yield* flag("serial:on", "off");
        }),
    );

    it.effect(
      "refuses to cancel a scheduled slot that has already ended, and the job's later slots still run",
      () =>
        Effect.gen(function* () {
          const from = seen.runs.length;
          const serialCalls = Effect.map(
            calls,
            (all) => all.filter((call) => call.key.startsWith("serial:")).length,
          );
          yield* flag("serial:fail", "off");
          yield* flag("serial:on", "on");
          const ended = yield* eventuallyWithin(
            Effect.flatMap(take, () => {
              const done = seen.runs
                .slice(from)
                .find(
                  (update) =>
                    update.run.kind === "scheduled" &&
                    update.run.job === "serial" &&
                    update.status === "completed",
                );
              return done?.run.kind === "scheduled"
                ? Effect.succeed(done.run.slot)
                : Effect.fail("no serial slot has completed yet");
            }),
            "60 seconds",
          );
          yield* take;
          const atCancel = seen.runs.length;
          const answer = yield* control("cancel", {
            kind: "scheduled",
            job: "serial",
            slot: ended,
          });
          const before = yield* serialCalls;
          yield* eventuallyWithin(
            Effect.flatMap(serialCalls, (count) =>
              count >= before + 2
                ? Effect.void
                : Effect.fail(
                    `the job ran ${count - before} slot(s) after the ended one was cancelled, not 2`,
                  ),
            ),
            "30 seconds",
          );
          expect(answer, "the ended slot is not cancelled").toMatchObject({
            ok: false,
            error: { reason: "RunEnded" },
          });
          yield* take;
          expect(
            seen.runs
              .slice(atCancel)
              .filter(
                (update) =>
                  update.run.kind === "scheduled" &&
                  update.run.job === "serial" &&
                  update.run.slot === ended,
              )
              .map((update) => update.status),
            "and the cancel writes no cancelled record over it",
          ).not.toContain("cancelled");
        }).pipe(Effect.ensuring(flag("serial:on", "off"))),
    );

    it.effect(
      "cancelling a scheduled slot while its attempt runs reads cancelling until that attempt ends, then records how it ended, never cancelled over work that completed, and the slot is not run again",
      () =>
        Effect.gen(function* () {
          yield* flag("slow:on", "on");
          const started = yield* eventuallyWithin(
            Effect.flatMap(calls, (all) => {
              const first = all.find((call) => call.key.startsWith("slow-started:"));
              return first === undefined
                ? Effect.fail("no slow attempt has started yet")
                : Effect.succeed(first.key.slice("slow-started:".length));
            }),
            "60 seconds",
          );
          yield* take;
          const atCancel = seen.runs.length;
          const answer = yield* control("cancel", {
            kind: "scheduled",
            job: "slow",
            slot: started,
          });
          yield* flag("slow:on", "off");
          yield* Effect.sleep("12 seconds");
          yield* take;
          expect(answer, "a running attempt is sent the cancel").toEqual({
            ok: true,
            value: { run: { kind: "scheduled", job: "slow", slot: started }, action: "cancelling" },
          });
          expect(
            seen.runs
              .slice(atCancel)
              .filter(
                (update) =>
                  update.run.kind === "scheduled" &&
                  update.run.job === "slow" &&
                  update.run.slot === started,
              )
              .map((update) => update.status),
            "the record says what happened to the attempt",
          ).toEqual(["cancelling", "completed"]);
          const ofSlot = (yield* calls)
            .map((call) => call.key)
            .filter((key) => key === `slow-started:${started}` || key === `slow:${started}`);
          expect(
            ofSlot,
            "the attempt ran once and finished, and the slot was not run again",
          ).toEqual([`slow-started:${started}`, `slow:${started}`]);
        }).pipe(Effect.ensuring(flag("slow:on", "off"))),
    );

    for (const job of ["serial", "slots"] as const) {
      it.effect(
        `runs the ${job === "serial" ? "calculateNextRunFromPrevious" : "default-mode"} job now without doubling its schedule`,
        () =>
          Effect.gen(function* () {
            const since = Date.now();
            yield* flag(`${job}:fail`, "off");
            yield* flag(`${job}:on`, "on");
            yield* Effect.sleep("3 seconds");
            const answer = yield* runJob(job);
            expect(answer.ok).toBe(true);
            const manual =
              answer.ok && answer.value.run.kind === "scheduled" ? answer.value.run.slot : "";
            expect(manual).not.toMatch(/:\d\d\.000Z$/u);
            yield* eventuallyWithin(
              Effect.flatMap(calls, (all) =>
                all.some((call) => call.key === `${job}:${manual}`)
                  ? Effect.void
                  : Effect.fail("the run-now slot has not run yet"),
              ),
              "60 seconds",
            );
            yield* Effect.sleep("3 seconds");
            yield* flag(`${job}:on`, "off");
            const all = (yield* calls).filter(
              (call) => call.key.startsWith(`${job}:`) && call.at >= since,
            );
            const perSlot = new Map<string, number>();
            for (const call of all) perSlot.set(call.key, (perSlot.get(call.key) ?? 0) + 1);
            expect([...perSlot.values()].every((count) => count === 1)).toBe(true);
          }),
      );
    }
  },
);
