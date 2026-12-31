import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { startAnswers } from "../testing/start-answers.ts";
import { type Due, statelessHostWith } from "../testing/stateless-host.ts";
import declarations from "./suspended-starts.verifies.ts";

const promise = <A>(run: () => Promise<A>) => Effect.promise(run);

tests(declarations, {
  "due-work-waits": property(
    {},
    () =>
      Effect.gen(function* () {
        const starts = startAnswers();
        const host = yield* statelessHostWith(starts.capabilities);
        yield* promise(() => host.pause(1_000));
        const wakes = () => host.observed().wakes.length;
        const before = wakes();
        const askedDuring = (work: () => Promise<unknown>) =>
          promise(async () => {
            const asked = starts.asked().length;
            await work();
            return starts.asked().length - asked;
          });
        const redeploy = async () => {
          expect((await host.redeploy()).ok, host.output()).toBe(true);
        };
        starts.answer("refused");
        const refused = yield* askedDuring(async () => {
          await host.json("POST", "/schedule?in=500");
          await host.pause(3_000);
          await redeploy();
        });
        expect(refused, host.output()).toBeGreaterThan(1);
        expect(refused, host.output()).toBeLessThan(10);
        starts.answer("unread");
        const unread = yield* askedDuring(async () => {
          await host.json("POST", "/schedule?in=-3600000");
          await host.pause(1_000);
          await Promise.all(Array.from({ length: 5 }, () => host.json("GET", "/due")));
          await host.pause(500);
        });
        expect(unread, host.output()).toBe(1);
        yield* promise(redeploy);
        yield* promise(() => host.pause(1_000));
        expect(wakes(), host.output()).toBe(before);
        expect(new Set(starts.asked())).toEqual(new Set(["organization:local"]));
        starts.answer("allowed");
        const ended = yield* promise(() =>
          host.observedUntil((seen) => seen.wakes[before]?.endedAt ?? undefined, 15_000),
        );
        expect(ended, host.output()).toBeDefined();
        const due = yield* promise(() => host.json<ReadonlyArray<Due>>("GET", "/due"));
        expect(due.map((each) => each.doneAt !== null)).toEqual([true, true]);
        yield* promise(() => host.pause(1_000));
        expect(wakes(), host.output()).toBe(before + 1);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
