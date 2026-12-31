import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { AppId, AppSlug, VersionId } from "@executor-js/sdk/core";
import { Deferred, Effect, Fiber } from "effect";
import { defaultMcpLimits, defaultMcpRuntimeLimits, type McpBackend } from "../src/index.ts";
import { accountsKey } from "../src/implementation/accounts.ts";
import { TestClock } from "effect/testing";
import {
  describeCatalog,
  executeProgram,
  executionProgress,
} from "../src/implementation/execute.ts";

setFlagsFromString("--expose-gc");
const runCollector = runInNewContext("gc") as () => void;
const heldBytes = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))).pipe(
  Effect.map(() => {
    runCollector();
    const { heapUsed, external } = process.memoryUsage();
    return heapUsed + external;
  }),
);

export const runOverLargeLists = (input: {
  readonly apps: number;
  readonly tools: number;
  readonly chars: number;
}) =>
  Effect.gen(function* () {
    const apps = Array.from({ length: input.apps }, (_, index) => ({
      id: `app_${index}` as AppId,
      name: `App ${index}`,
      slug: `app${index}` as AppSlug,
      activeVersion: `version_${index}` as VersionId,
    }));
    const waiting = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    const reads: Array<string> = [];
    const calls: Array<unknown> = [];
    const unused = Effect.die("not used by this test");
    const tool = (app: (typeof apps)[number], index: number) => ({
      app: app.id,
      version: app.activeVersion,
      name: `tool${index}`,
      description: `Reads ${app.slug} ${index}.`,
      readOnly: index % 2 === 0,
      inputSchema: {
        type: "object",
        properties: {
          [`field${index}`]: {
            type: "string",
            description: Buffer.from("text ".repeat(input.chars / input.tools / 5)).toString(),
          },
          ...(index === 1 ? { [accountsKey]: { type: "object" } } : {}),
        },
        required: [`field${index}`],
      },
    });
    const backend = {
      listApps: () => Effect.succeed(apps),
      listAccounts: () => Effect.succeed({}),
      listTools: ({ app, version }: { readonly app: AppId; readonly version?: VersionId }) =>
        Effect.sync(() => {
          const listed = apps.find((candidate) => candidate.id === app)!;
          reads.push(`${listed.slug} ${version ?? "active"}`);
          return {
            version: listed.activeVersion,
            accounts: { app: {}, user: {} },
            routers: [],
            items: Array.from({ length: input.tools }, (_, index) => tool(listed, index)),
          };
        }),
      callTool: (call: { readonly tool: string; readonly kind?: string }) => {
        calls.push({ tool: call.tool, kind: call.kind });
        return call.tool === "tool2"
          ? Deferred.succeed(waiting, undefined).pipe(
              Effect.andThen(Deferred.await(answer)),
              Effect.as({ status: "completed", value: "waited" }),
            )
          : Effect.succeed({ status: "completed", value: "called" });
      },
      listSkills: () => unused,
      readSkill: () => unused,
      openSkill: () => unused,
      bundleSkills: () => unused,
      authorizeElicitation: () => unused,
      searchableTools: () => unused,
      searchTools: () => unused,
      resumeInvocation: () => unused,
      findEventSubscription: () => unused,
      subscribeEvent: () => unused,
      unsubscribeEvent: () => unused,
    } as unknown as McpBackend<Error>;
    const code = `
      const called = [];
      for (const slug of ${JSON.stringify(apps.map(({ slug }) => slug))})
        called.push(await tools[slug].tool1({ field1: "x" }));
      called.push(await tools.app0.tool2({ field2: "x" }));
      const described = await tools.search.describe({ paths: ["app0.tool3", "app0.tool9999"] });
      const refused = await tools.app0.tool3({ field3: "x", ${JSON.stringify(accountsKey)}: {} })
        .then(() => "accepted", (error) => error.message);
      const chosen = await tools.app0.tool1({ field1: "x", ${JSON.stringify(accountsKey)}: {} });
      return { called, described, refused, chosen };`;
    const before = yield* heldBytes;
    const running = yield* Effect.forkChild(
      executeProgram(code)(
        backend,
        { ...defaultMcpLimits, ...defaultMcpRuntimeLimits },
        Effect.never,
        executionProgress(undefined),
      ),
    );
    yield* Deferred.await(waiting);
    let held = Number.POSITIVE_INFINITY;
    for (const _attempt of Array.from({ length: 10 }))
      held = Math.min(held, (yield* heldBytes) - before);
    yield* Deferred.succeed(answer, undefined);
    const { execution } = yield* Fiber.join(running);
    return { held, execution, reads, calls };
  });

export type ReadAgain = "answers" | "fails" | "never answers" | "lost the tool";

export const describeAfterLoading = (input: {
  readonly again: ReadAgain;
  readonly paths: number;
}) =>
  Effect.gen(function* () {
    const reads: Array<string> = [];
    const loaded = yield* Deferred.make<void>();
    const collected = yield* Deferred.make<void>();
    const apps = ["broken", "fine"].map((slug) => ({
      id: `app_${slug}` as AppId,
      name: slug,
      slug: slug as AppSlug,
      activeVersion: `version_${slug}` as VersionId,
    }));
    const unused = Effect.die("not used by this test");
    const listOf = (app: (typeof apps)[number], tools: number) => ({
      version: app.activeVersion,
      accounts: { app: {}, user: {} },
      routers: [],
      items: Array.from({ length: tools }, (_, index) => ({
        app: app.id,
        version: app.activeVersion,
        name: `tool${index}`,
        description: `Reads ${app.slug} ${index}.`,
        readOnly: true,
        inputSchema: { type: "object", properties: { [`field${index}`]: { type: "string" } } },
      })),
    });
    const backend = {
      listApps: () => Effect.succeed(apps),
      listAccounts: () => Effect.succeed({}),
      listTools: ({ app }: { readonly app: AppId }) =>
        Effect.suspend((): Effect.Effect<unknown, Error> => {
          const listed = apps.find((candidate) => candidate.id === app)!;
          const again = reads.includes(listed.slug);
          reads.push(listed.slug);
          if (listed.slug === "fine")
            return Effect.forEach(Array.from({ length: 5 }), () => heldBytes).pipe(
              Effect.andThen(Effect.sync(() => listOf(listed, 10))),
            );
          if (!again || input.again === "answers") return Effect.sync(() => listOf(listed, 10));
          if (input.again === "lost the tool") return Effect.sync(() => listOf(listed, 0));
          return input.again === "fails" ? Effect.fail(new Error("unavailable")) : Effect.never;
        }),
      callTool: () =>
        Deferred.succeed(loaded, undefined).pipe(
          Effect.andThen(Deferred.await(collected)),
          Effect.as({ status: "completed", value: 1 }),
        ),
      listSkills: () => unused,
      readSkill: () => unused,
      openSkill: () => unused,
      bundleSkills: () => unused,
      authorizeElicitation: () => unused,
      searchableTools: () => unused,
      searchTools: () => unused,
      resumeInvocation: () => unused,
      findEventSubscription: () => unused,
      subscribeEvent: () => unused,
      unsubscribeEvent: () => unused,
    } as unknown as McpBackend<Error>;
    const paths = [
      ...Array.from({ length: input.paths }, (_, index) => `broken.tool${index}`),
      "fine.tool0",
    ];
    const outside = yield* describeCatalog(backend, { paths });
    const readsOutside = reads.splice(0);
    const code = `
      const names = ["broken", "fine"];
      await Promise.all(names.map((slug) => tools[slug].tool9({})));
      return await tools.search.describe({ paths: ${JSON.stringify(paths)} });`;
    const running = yield* Effect.forkChild(
      executeProgram(code)(
        backend,
        { ...defaultMcpLimits, ...defaultMcpRuntimeLimits },
        Effect.never,
        executionProgress(undefined),
      ),
    );
    yield* Deferred.await(loaded);
    for (const _attempt of Array.from({ length: 10 })) yield* heldBytes;
    yield* Deferred.succeed(collected, undefined);
    let seconds = 0;
    while (running.pollUnsafe() === undefined && seconds < 60) {
      yield* heldBytes;
      yield* TestClock.adjust("1 second");
      seconds += 1;
    }
    const { execution } = yield* Fiber.join(running);
    return { outside, readsOutside, execution, seconds };
  });
