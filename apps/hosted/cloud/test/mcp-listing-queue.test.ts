import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Deferred, Effect, Exit, Fiber, Option, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { mcpRequestAttributes } from "../src/implementation/mcp-request-method.ts";
import { isListing } from "../src/implementation/mcp-listing-queue.ts";
import { listingRequests } from "../testing/listing-requests.ts";
import declarations from "./mcp-listing-queue.verifies.ts";

const Fate = Schema.Literals(["answers", "fails", "leaves while waiting", "leaves while running"]);
const wait = 1_000;

tests(declarations, {
  "waits-its-turn": property(
    {
      slots: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
      fates: Schema.Array(Fate).check(Schema.isBetweenLength(1, 24)),
    },
    ({ slots, fates }) =>
      Effect.gen(function* () {
        const { arrive, pass } = listingRequests(slots, wait);
        const running = new Set<number>();
        const started: Array<number> = [];
        let most = 0;
        const requests = yield* Effect.forEach(fates, (fate, index) =>
          Effect.gen(function* () {
            const finish = yield* Deferred.make<void>();
            const fiber = yield* arrive(
              Effect.sync(() => {
                running.add(index);
                started.push(index);
                most = Math.max(most, running.size);
              }).pipe(
                Effect.andThen(Deferred.await(finish)),
                Effect.andThen(
                  fate === "fails"
                    ? Effect.fail("failed" as const)
                    : Effect.succeed(HttpServerResponse.text(String(index))),
                ),
                Effect.ensuring(Effect.sync(() => running.delete(index))),
              ),
            );
            return { index, fate, finish, fiber };
          }),
        );
        const leaves = requests.filter(
          ({ fate, index }) => fate === "leaves while waiting" && index >= slots,
        );
        yield* Effect.forEach(leaves, ({ fiber }) => Fiber.interrupt(fiber));
        const staying = requests.filter((request) => !leaves.includes(request));
        for (const { index, fate, finish, fiber } of staying) {
          yield* pass(0);
          expect(running.has(index)).toBe(true);
          if (fate === "leaves while running") {
            yield* Fiber.interrupt(fiber);
            continue;
          }
          yield* Deferred.succeed(finish, undefined);
          const exit = yield* Fiber.await(fiber);
          expect(Exit.isSuccess(exit)).toBe(fate !== "fails");
          if (Exit.isSuccess(exit)) expect(exit.value.status).toBe(200);
        }
        expect(started).toEqual(staying.map(({ index }) => index));
        expect(most).toBeLessThanOrEqual(slots);

        const hold = yield* Deferred.make<void>();
        const answer = Effect.as(Deferred.await(hold), HttpServerResponse.text("held"));
        const held = yield* Effect.forEach(Array.from({ length: slots }), () => arrive(answer));
        const late = yield* arrive(answer);
        yield* pass(wait);
        expect(late.pollUnsafe()).toBeDefined();
        const refused = yield* Fiber.join(late);
        expect(refused.status).toBe(503);
        expect(refused.headers["retry-after"]).toBe("2");
        yield* Deferred.succeed(hold, undefined);
        yield* Effect.forEach(held, (fiber) => Fiber.join(fiber));
        const next = yield* arrive(Effect.succeed(HttpServerResponse.text("next")));
        expect((yield* Fiber.join(next)).status).toBe(200);

        for (const method of ["tools/list", "prompts/list", "server/discover"])
          expect(isListing("POST", method)).toBe(true);
        for (const method of [
          "tools/call",
          "subscriptions/listen",
          "response",
          "notifications/cancelled",
          "initialize",
          "batch",
          undefined,
        ])
          expect(isListing("POST", method)).toBe(false);
        expect(isListing("GET", "tools/list")).toBe(false);
        const sent = (method: string) =>
          mcpRequestAttributes(Option.some({ jsonrpc: "2.0", id: 1, method }))["rpc.method"];
        expect(isListing("POST", sent("skills/list"))).toBe(true);
        for (const method of ["skills/get", "resources/read", "prompts/get", "unknown/method"])
          expect(isListing("POST", sent(method))).toBe(false);
      }),
  ),
});
