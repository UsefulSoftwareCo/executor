import type { ToolSearchListing } from "@executor-js/sdk/core";
import { Effect, Fiber, Tracer } from "effect";
import { defaultMcpLimits, type McpBackend } from "../src/index.ts";
import { makeExecutions } from "../src/implementation/executions.ts";
import { accounts, version } from "./notes-session.ts";

const unused = Effect.die("not used by this test");
const backend: McpBackend<Error> = {
  listApps: () => Effect.succeed([]),
  hintAppBySlug: () => unused,
  listAccounts: () => unused,
  listTools: () => unused,
  searchableTools: () =>
    Effect.succeed({
      listing: "listing_notes" as ToolSearchListing,
      version,
      accounts,
      routers: [],
    }),
  searchTools: () => unused,
  listSkills: () => unused,
  bundleSkills: () => unused,
  readSkill: () => unused,
  openSkill: () => unused,
  authorizeElicitation: () => unused,
  findEventSubscription: () => unused,
  subscribeEvent: () => unused,
  unsubscribeEvent: () => unused,
  callTool: () => unused,
  resumeInvocation: () => unused,
};

// external: Effect's scheduler hands over after 2,048 steps of a fiber, which is where an interruption is noticed.
const stepsBeforeHandover = 2_048;

export const interruptedStarts = Effect.gen(function* () {
  const executions = yield* makeExecutions(defaultMcpLimits);
  const left: number[] = [];
  let started = 0;
  const start = executions.execute(
    "test",
    backend,
    () =>
      Effect.andThen(
        Effect.sync(() => (started += 1)),
        Effect.never,
      ),
    "result",
  );
  for (let steps = stepsBeforeHandover - 200; steps <= stepsBeforeHandover; steps += 1) {
    const starting = yield* Effect.forkChild(
      Effect.andThen(Effect.replicateEffect(Effect.void, steps, { discard: true }), start),
      { startImmediately: true },
    );
    yield* Fiber.interrupt(starting);
    if (executions.live() > 0) left.push(steps);
  }
  return { left, started, programs: executions.live() };
});

export const failedStarts = Effect.gen(function* () {
  const executions = yield* makeExecutions(defaultMcpLimits);
  const start = executions.execute("test", backend, () => Effect.never, "result");
  const broken = Tracer.make({
    span: (options) => {
      if (options.name === "mcp.execution.started") throw new Error("no span");
      return new Tracer.NativeSpan(options);
    },
  });
  const ends = yield* Effect.replicateEffect(Effect.exit(Effect.withTracer(start, broken)), 3);
  return {
    failed: ends.filter((end) => end._tag === "Failure").length,
    programs: executions.live(),
  };
});
