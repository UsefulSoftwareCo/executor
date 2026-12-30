import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Fiber, Schema } from "effect";
import { caller, changingWorld, lists, readMillis } from "../testing/shared-lists.ts";
import declarations from "./mcp-shared-lists.verifies.ts";

const Step = Schema.Union([
  Schema.Struct({
    does: Schema.Literals(["asks", "asks", "asks", "asks then leaves"]),
    user: Schema.Literals(["ada", "ada", "ben"]),
    organization: Schema.Literals(["here", "here", "elsewhere"]),
    connection: Schema.Literals(["laptop", "laptop", "phone"]),
    role: Schema.Literals(["member", "member", "admin"]),
    apps: Schema.Literals(["all", "all", "some"]),
    asks: Schema.Literals(["declared", "declared", "prompts", "both"]),
    address: Schema.Literals(["model", "model", "browser"]),
  }),
  Schema.Struct({ does: Schema.Literals(["change", "database fails", "database works"]) }),
  Schema.Struct({ does: Schema.Literal("pass"), millis: Schema.Literals([30, 100]) }),
]);

tests(declarations, {
  "are-the-callers-own-and-current": property(
    { steps: Schema.Array(Step).check(Schema.isBetweenLength(4, 40)) },
    ({ steps }) =>
      Effect.gen(function* () {
        const { world, ask, pass } = changingWorld();
        const failures = { possible: false };
        const asked = [];
        for (const step of steps) {
          if ("user" in step) {
            const access = caller({ ...step, apps: step.apps === "all" ? "all" : ["app_one"] });
            const asks = step.asks === "both" ? lists : [step.asks];
            const fiber = yield* ask(access, asks, step.address);
            if (step.does === "asks then leaves") {
              yield* pass(30);
              yield* Fiber.interrupt(fiber);
              continue;
            }
            asked.push({
              fiber,
              reader: JSON.stringify(access),
              asks,
              changes: world.changes,
            });
          } else if (step.does === "pass") yield* pass(step.millis);
          else if (step.does === "change") world.changes += 1;
          else if (step.does === "database fails") failures.possible = world.failing = true;
          else world.failing = false;
        }
        world.failing = false;
        yield* pass(readMillis * (steps.length * 2 + 2));
        for (const { fiber, reader, asks, changes } of asked) {
          expect(fiber.pollUnsafe()).toBeDefined();
          const exit = yield* Fiber.await(fiber);
          if (Exit.isFailure(exit)) {
            expect(failures.possible).toBe(true);
            continue;
          }
          expect(exit.value.map(({ list }) => list)).toEqual(asks);
          for (const saw of exit.value) {
            expect(saw.reader).toBe(reader);
            expect(saw.changes).toBeGreaterThanOrEqual(changes);
          }
        }

        const people = ["ada", "ben"].flatMap((user) =>
          ["here", "elsewhere"].flatMap((organization) =>
            ["laptop", "phone"].map((connection) => ({
              user,
              organization,
              connection,
              role: "member" as const,
              apps: "all" as const,
              address: "model" as const,
            })),
          ),
        );
        const [ada] = people;
        if (ada === undefined) return;
        const callers = [
          ...people,
          { ...ada, role: "admin" as const },
          { ...ada, apps: ["app_one"] },
          { ...ada, address: "browser" as const },
        ];
        const before = world.reads;
        const together = [];
        for (const _time of Array.from({ length: 6 }))
          for (const { address, ...person } of callers) {
            const access = caller(person);
            const fiber = yield* ask(access, ["declared"], address);
            together.push({ fiber, reader: JSON.stringify(access) });
          }
        yield* pass(readMillis * 2);
        for (const { fiber, reader } of together)
          expect((yield* Fiber.join(fiber)).map((saw) => saw.reader)).toEqual([reader]);
        expect(world.reads - before).toBe(callers.length * 3);

        const access = caller(ada);
        const early = yield* ask(access, ["declared", "prompts"], "model");
        yield* pass(readMillis / 2);
        const busy = [
          yield* ask(access, ["prompts"], "model"),
          yield* ask(access, ["prompts"], "model"),
        ];
        yield* pass(readMillis / 2);
        world.changes += 1;
        const joining = { fiber: yield* ask(access, ["prompts"], "model"), changes: world.changes };
        yield* pass(readMillis / 2);
        world.changes += 1;
        const later = { fiber: yield* ask(access, ["prompts"], "model"), changes: world.changes };
        yield* pass(readMillis * 3);
        for (const fiber of [early, ...busy]) yield* Fiber.join(fiber);
        for (const { fiber, changes } of [joining, later])
          for (const saw of yield* Fiber.join(fiber))
            expect(saw.changes).toBeGreaterThanOrEqual(changes);
      }),
    { runs: 60 },
  ),
});
