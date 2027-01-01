import { Effect, Fiber, type Supervisor } from "effect";
import { TestClock } from "effect/testing";
import type { SkillRequest } from "./deployment-skills.ts";

const listMs = 2_500;
const readMs = 600;

export const slowRemote = (
  answers: (request: SkillRequest) => Promise<Response> | "never" = (request) => request.answer(),
) =>
  Effect.gen(function* () {
    const clock = yield* TestClock.testClockWith(Effect.succeed);
    const context = yield* Effect.context<never>();
    const reads: Array<string> = [];
    const requests = new Map<string, number>();
    const readsAsked = new Map<number, number>();
    const underWay = new Set<SkillRequest>();
    let most = 0;
    const working = new Set<Fiber.Fiber<unknown, unknown>>();
    const waiting = new Set<Fiber.Fiber<unknown, unknown>>();
    const unanswered = new Set<SkillRequest>();
    const checks = new Set<() => void>();
    let changes = 0;
    const changed = () => {
      changes += 1;
      for (const check of checks) queueMicrotask(check);
    };
    const supervisor: Supervisor.Supervisor = {
      onStart: (fiber) => {
        changes += 1;
        working.add(fiber);
      },
      onBlock: (fiber, blockedOn) => {
        working.delete(fiber);
        if (blockedOn === undefined) waiting.add(fiber);
        changed();
      },
      onUnblock: (fiber) => {
        changes += 1;
        waiting.delete(fiber);
        working.add(fiber);
      },
      onEnd: (fiber) => {
        working.delete(fiber);
        changed();
      },
    };
    const onlyThisServerIsWaitedFor = () =>
      working.size === 0 && unanswered.size > 0 && waiting.size === unanswered.size;
    const until = (ready: () => boolean) =>
      Effect.callback<void>((resume) => {
        const check = () => {
          if (!checks.has(check) || !ready()) return;
          checks.delete(check);
          resume(Effect.void);
        };
        checks.add(check);
        check();
      });
    const nothingIsAboutToRun = Effect.suspend(() => {
      const before = changes;
      return Effect.callback<boolean>((resume) => {
        setImmediate(() => resume(Effect.succeed(changes === before)));
      });
    });
    const answerAfter = async (request: SkillRequest, ms: number) => {
      const answer = answers(request);
      const response = answer === "never" ? undefined : await answer;
      const noLongerWaitedFor = () => {
        unanswered.delete(request);
        changed();
      };
      unanswered.add(request);
      request.signal.addEventListener("abort", noLongerWaitedFor, { once: true });
      changed();
      if (response === undefined) return new Promise<Response>(() => {});
      return Effect.runPromiseWith(context)(
        Effect.sleep(ms).pipe(Effect.andThen(Effect.sync(noLongerWaitedFor)), Effect.as(response)),
      );
    };
    return {
      reads,
      asked: () => ({
        requests: Object.fromEntries(requests),
        mostReadsAtOnce: most,
        readsAskedTogether: [...readsAsked.values()],
      }),
      onRequest: (method: string) => {
        requests.set(method, (requests.get(method) ?? 0) + 1);
      },
      onSkillRequest: async (request: SkillRequest) => {
        if (request.method === "skills/list") return answerAfter(request, listMs);
        reads.push(request.uri ?? "");
        const now = clock.currentTimeMillisUnsafe();
        readsAsked.set(now, (readsAsked.get(now) ?? 0) + 1);
        underWay.add(request);
        most = Math.max(most, underWay.size);
        const response = await answerAfter(request, readMs);
        underWay.delete(request);
        return response;
      },
      onItsTime: <A, E, R>(work: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          reads.length = 0;
          most = 0;
          requests.clear();
          readsAsked.clear();
          const running = yield* Effect.forkChild(Effect.withSupervisor(work, supervisor));
          let ended = false;
          running.addObserver(() => {
            ended = true;
            changed();
          });
          while (true) {
            yield* until(() => ended || onlyThisServerIsWaitedFor());
            if (ended) return yield* Fiber.join(running);
            if (!(yield* nothingIsAboutToRun)) continue;
            const [next] = clock.stateUnsafe().sleeps;
            if (next === undefined)
              return yield* Effect.die(
                new Error("Executor waits without a limit for a server that never answers."),
              );
            yield* clock.setTime(next[0]);
          }
        }),
    };
  });
