import { makeHandoff, type Handoff } from "@executor-js/sdk/core";
import { Clock, Context, Effect, Exit, Fiber, Option, Scope, Stream } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";
import { ToolNotRunYet, type ResultLimits } from "../contracts/execute.ts";
import { resultSize } from "./result-room.ts";

const largeResultBytes = 1_000_000;
const sentPieceBytes = 65_536;
const rememberedSizes = 256;
const rememberedAsking = 4_096;
const comparedResults = 9;
const overdueAtOnce = 2;
const comparableInputChars = 2_000;
const firstOfAKind = 2;
const firstOfATool = 4;

const CurrentAnswer = Context.Reference<Scope.Scope | undefined>("executor/mcp/CurrentAnswer", {
  defaultValue: () => undefined,
});

const inPieces = (part: Uint8Array) =>
  Stream.fromIterable(
    Array.from({ length: Math.ceil(part.byteLength / sentPieceBytes) }, (_, index) =>
      part.subarray(index * sentPieceBytes, (index + 1) * sentPieceBytes),
    ),
  );

const sizeAndType = (body: HttpBody.Stream | HttpBody.Uint8Array) => ({
  type: body.contentType,
  length: body.contentLength,
});

export const holdingUntilSent = <E, R>(
  handled: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const answer = yield* Scope.make();
      const sent = Scope.close(answer, Exit.void);
      const response = yield* restore(Effect.provideService(handled, CurrentAnswer, answer)).pipe(
        Effect.onError(() => sent),
      );
      const { body } = response;
      const content =
        body instanceof HttpBody.Stream
          ? { ...sizeAndType(body), parts: body.stream }
          : body instanceof HttpBody.Uint8Array && body.body.byteLength > sentPieceBytes
            ? { ...sizeAndType(body), parts: Stream.succeed(body.body) }
            : undefined;
      if (content === undefined) return yield* Effect.as(sent, response);
      return HttpServerResponse.setBody(
        response,
        HttpBody.stream(
          content.parts.pipe(Stream.flatMap(inPieces), Stream.rechunk(1), Stream.ensuring(sent)),
          content.type,
          content.length,
        ),
      );
    }),
  );

type Restore = <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;

type Turn = "given" | "excused" | "refused";

interface Place {
  readonly bytes: number;
  readonly kind: string;
  readonly turn: Handoff<Turn>;
  excused: boolean;
}

const makeTurns = (capacity: number) => {
  const state = { used: 0 };
  const waiting: Array<Place> = [];
  const fits = (bytes: number) => state.used === 0 || state.used + bytes <= capacity;
  const admit = Effect.suspend(() => {
    const given: Array<Effect.Effect<boolean>> = [];
    for (let next = waiting[0]; next !== undefined && fits(next.bytes); next = waiting[0]) {
      waiting.shift();
      state.used += next.bytes;
      given.push(next.turn.settle("given"));
    }
    return Effect.all(given, { discard: true });
  });
  const release = (bytes: number) =>
    Effect.suspend(() => {
      state.used -= bytes;
      return admit;
    });
  return {
    used: () => state.used,
    release,
    take: (bytes: number) =>
      Effect.sync(() => {
        state.used += bytes;
      }),
    excuse: (kind: string) =>
      Effect.suspend(() => {
        const excused = waiting.filter((place) => place.kind === kind);
        for (const place of excused) {
          place.excused = true;
          waiting.splice(waiting.indexOf(place), 1);
        }
        return Effect.andThen(
          Effect.all(
            excused.map(({ turn }) => turn.settle("excused")),
            { discard: true },
          ),
          admit,
        );
      }),
    wait: (bytes: number, kind: string, millis: number, restore: Restore): Effect.Effect<Turn> =>
      Effect.suspend(() => {
        if (waiting.length === 0 && fits(bytes)) {
          state.used += bytes;
          return Effect.succeed("given" as const);
        }
        const place: Place = { bytes, kind, excused: false, turn: makeHandoff<Turn>() };
        waiting.push(place);
        const leave = Effect.suspend(() => {
          const at = waiting.indexOf(place);
          if (at === -1) return place.excused ? Effect.void : release(bytes);
          waiting.splice(at, 1);
          return admit;
        });
        return restore(Effect.timeoutOption(place.turn.await, millis)).pipe(
          Effect.onInterrupt(() => leave),
          Effect.flatMap((turn) =>
            Option.isSome(turn) ? Effect.succeed(turn.value) : Effect.as(leave, "refused" as const),
          ),
        );
      }),
  };
};

const newest = <K, V>(kept: Map<K, V>, key: K, value: V) => {
  kept.delete(key);
  kept.set(key, value);
  if (kept.size > rememberedSizes) kept.delete(kept.keys().next().value!);
};

const makeSizes = () => {
  const exact = new Map<string, number>();
  const recent = new Map<string, ReadonlyArray<number>>();
  return {
    remember: ({ tool, same }: CallKeys, memory: number) => {
      const bytes = memory < largeResultBytes ? 0 : memory;
      if (same !== undefined) newest(exact, same, bytes);
      newest(recent, tool, [...(recent.get(tool) ?? []), bytes].slice(-comparedResults));
    },
    known: ({ same }: CallKeys) => (same === undefined ? undefined : exact.get(same)),
    guessed: ({ tool }: CallKeys) => {
      const sizes = recent.get(tool)?.toSorted((left, right) => left - right);
      return sizes?.[Math.floor((sizes.length - 1) / 2)];
    },
  };
};

interface CallKeys {
  readonly tool: string;
  readonly same: string | undefined;
}

export interface TurnCall {
  readonly app: string;
  readonly tool: string;
  readonly input?: unknown;
}

export interface TurnRun {
  readonly scope: Scope.Scope;
  readonly answersWhole: boolean;
}

const completedValue = (result: { readonly status: string }) =>
  result.status === "completed" && "value" in result ? { value: result.value } : undefined;

export const makeResultTurns = (limits: ResultLimits | undefined, host: Scope.Scope) => {
  const running = makeTurns(limits?.turns?.runningBytes ?? 0);
  const answering = makeTurns(limits?.turns?.answeringBytes ?? 0);
  const overdue = makeTurns(overdueAtOnce);
  const answers = new WeakSet<Scope.Scope>();
  const until = (sent: Scope.Scope, release: Effect.Effect<void>, millis: number) =>
    Effect.gen(function* () {
      const held = { yet: true };
      const once = Effect.suspend(() => {
        if (!held.yet) return Effect.void;
        held.yet = false;
        return release;
      });
      if (host.state._tag === "Closed") return yield* once;
      const longest = yield* Effect.forkIn(Effect.ensuring(Effect.sleep(millis), once), host, {
        startImmediately: true,
      });
      yield* Scope.addFinalizer(sent, Effect.andThen(once, Fiber.interrupt(longest)));
    });
  const sizes = makeSizes();
  const asksFirst = new Set<string>();
  const alike = new Map<string, { running: number; readonly first: Handoff<void> }>();
  const unsized = new Map<string, ReturnType<typeof makeTurns>>();
  const sized = (tool: string) =>
    Effect.suspend(() => {
      const places = unsized.get(tool);
      unsized.delete(tool);
      return places?.excuse(tool) ?? Effect.void;
    });
  const awaitSize = (tool: string, millis: number, restore: Restore) =>
    Effect.suspend(() => {
      const places = unsized.get(tool) ?? makeTurns(firstOfATool);
      unsized.set(tool, places);
      const leave = Effect.andThen(
        places.release(1),
        Effect.sync(() => {
          if (places.used() === 0 && unsized.get(tool) === places) unsized.delete(tool);
        }),
      );
      return Effect.map(places.wait(1, tool, millis, restore), (turn) =>
        turn === "given" ? leave : Effect.void,
      );
    });
  const keysOf = (call: TurnCall): CallKeys => {
    const tool = JSON.stringify([call.app, call.tool]);
    const comparable = resultSize(call.input).text <= comparableInputChars;
    return { tool, same: comparable ? `${tool}${JSON.stringify(call.input)}` : undefined };
  };
  const expected = (keys: CallKeys) => {
    if (asksFirst.has(keys.tool)) return { bytes: 0, known: true };
    const known = sizes.known(keys);
    return known === undefined
      ? { bytes: sizes.guessed(keys), known: false }
      : { bytes: known, known: true };
  };
  const answer = (
    sent: Scope.Scope,
    bytes: number,
    millis: number,
    longest: number,
    restore: Restore,
  ) =>
    Effect.gen(function* () {
      const given = answers.has(sent)
        ? yield* Effect.as(answering.take(bytes), "given" as const)
        : yield* answering.wait(bytes, "answer", millis, restore);
      if (given !== "given") return;
      answers.add(sent);
      yield* until(sent, answering.release(bytes), longest);
    });

  const turns = limits?.turns;
  const copies = (limits?.copiesWhileAnswering ?? 1) - 1;
  return <A extends { readonly status: string }, E, R>(
    call: TurnCall,
    run: TurnRun,
    work: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | ToolNotRunYet, R> =>
    turns === undefined
      ? work
      : Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const sent = (yield* CurrentAnswer) ?? run.scope;
            const keys = keysOf(call);
            const { same } = keys;
            const began = yield* Clock.currentTimeMillis;
            const place: { leave: Effect.Effect<void>; aside: boolean } = {
              leave: Effect.void,
              aside: false,
            };
            const leave = Effect.suspend(() => {
              const { leave } = place;
              place.leave = Effect.void;
              return leave;
            });
            const wait = (turnsOf: typeof running, amount: number, millis: number) =>
              turnsOf.wait(amount, keys.tool, millis, restore);
            const sizeUnknown = () => expected(keys).bytes === undefined;
            const copied = () => {
              const known = same === undefined ? undefined : alike.get(same);
              return known !== undefined && known.running >= firstOfAKind ? known : undefined;
            };
            if (sizeUnknown() && copied() === undefined) {
              place.leave = yield* awaitSize(keys.tool, turns.guessMillis, restore);
              if (!sizeUnknown() || copied() !== undefined) yield* leave;
              const waited = (yield* Clock.currentTimeMillis) - began;
              if (waited > 0)
                yield* Effect.annotateCurrentSpan("executor.tool.size_waited_ms", waited);
            }
            const known = copied();
            if (known !== undefined && sizeUnknown()) {
              const waited = (yield* Clock.currentTimeMillis) - began;
              yield* restore(
                Effect.timeoutOption(known.first.await, Math.max(0, turns.firstMillis - waited)),
              );
              if (sizeUnknown()) {
                const turn = yield* wait(overdue, 1, turns.waitMillis - turns.firstMillis);
                if (turn === "given" && sizeUnknown()) {
                  place.leave = overdue.release(1);
                  place.aside = true;
                } else if (turn === "given") yield* overdue.release(1);
              }
            }
            const { bytes = 0, known: certain } = expected(keys);
            if (bytes > 0) {
              const cost = bytes * turns.copiesWhileArriving;
              let turn = yield* wait(running, cost, certain ? turns.waitMillis : turns.guessMillis);
              if (turn === "given") place.leave = running.release(cost);
              else if (turn === "refused" && !certain) {
                turn = yield* wait(overdue, 1, turns.waitMillis - turns.guessMillis);
                if (turn === "given") {
                  place.leave = overdue.release(1);
                  place.aside = true;
                }
              }
              const waited = (yield* Clock.currentTimeMillis) - began;
              if (waited > 0)
                yield* Effect.annotateCurrentSpan({
                  "executor.tool.turn_waited_ms": waited,
                  "executor.tool.turn": turn,
                });
              if (turn === "refused")
                return yield* new ToolNotRunYet({
                  megabytes: Math.ceil(running.used() / 1_000_000),
                  seconds: Math.round(turns.waitMillis / 1_000),
                });
            }
            const group =
              same === undefined
                ? undefined
                : (alike.get(same) ?? { running: 0, first: makeHandoff<void>() });
            if (group !== undefined && same !== undefined) {
              group.running += 1;
              alike.set(same, group);
            }
            return yield* restore(work).pipe(
              Effect.onExit((exit) =>
                Effect.gen(function* () {
                  const completed = Exit.isSuccess(exit) ? completedValue(exit.value) : undefined;
                  if (Exit.isSuccess(exit) && exit.value.status === "approval-required") {
                    asksFirst.delete(keys.tool);
                    asksFirst.add(keys.tool);
                    if (asksFirst.size > rememberedAsking)
                      asksFirst.delete(asksFirst.values().next().value!);
                    yield* sized(keys.tool);
                    yield* running.excuse(keys.tool);
                    yield* overdue.excuse(keys.tool);
                  }
                  const size = completed === undefined ? undefined : resultSize(completed.value);
                  if (size !== undefined) {
                    sizes.remember(keys, size.memory);
                    yield* sized(keys.tool);
                  }
                  if (group !== undefined && same !== undefined) {
                    group.running -= 1;
                    if (group.running === 0) alike.delete(same);
                    yield* group.first.settle(undefined);
                  }
                  if (size === undefined || size.memory < largeResultBytes || !run.answersWhole)
                    return yield* leave;
                  const cost = size.memory * turns.copiesWhileArriving;
                  yield* running.take(cost);
                  const { leave: leaveAside } = place;
                  if (place.aside) place.leave = Effect.void;
                  yield* leave;
                  const rest = Effect.sleep(
                    (size.memory / 1_000_000) * turns.restMillisPerMegabyte,
                  );
                  const free = Effect.andThen(
                    running.release(cost),
                    place.aside ? leaveAside : Effect.void,
                  );
                  yield* until(
                    sent,
                    Effect.suspend(() =>
                      host.state._tag === "Closed"
                        ? free
                        : Effect.asVoid(
                            Effect.forkIn(Effect.ensuring(rest, free), host, {
                              startImmediately: true,
                            }),
                          ),
                    ),
                    turns.longestMillis,
                  );
                  yield* answer(
                    sent,
                    size.text * copies,
                    turns.waitMillis,
                    turns.longestMillis,
                    restore,
                  );
                }),
              ),
            );
          }),
        );
};
