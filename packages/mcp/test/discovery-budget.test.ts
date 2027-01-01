import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import type { AppId, AppSlug, ToolSearchListing, VersionId } from "@executor-js/sdk/core";
import { Clock, Duration, Effect, Exit, Schema } from "effect";
import { defaultMcpLimits, defaultMcpRuntimeLimits, type McpBackend } from "../src/index.ts";
import { executeProgram, executionProgress, searchCatalog } from "../src/implementation/execute.ts";
import declarations from "./discovery-budget.verifies.ts";

const { discoveryConcurrency, discoveryIdleMs, discoveryWaitMs } = defaultMcpRuntimeLimits;

const backendOf = (count: number, wait: (app: AppId) => Effect.Effect<void>) => {
  const apps = Array.from({ length: count }, (_, index) => ({
    id: `app_${index}` as AppId,
    name: `App ${index}`,
    slug: `app${index}` as AppSlug,
    activeVersion: `version_${index}` as VersionId,
  }));
  let active = 0;
  let peak = 0;
  let lastCompleted = 0;
  let idleAtInterruption = 0;
  const elapsed = new Map<string, number>();
  const listing = (app: AppId) =>
    Effect.gen(function* () {
      const start = yield* Clock.currentTimeMillis;
      peak = Math.max(peak, ++active);
      yield* wait(app).pipe(
        Effect.onExit((exit) =>
          Effect.map(Clock.currentTimeMillis, (now) => {
            active--;
            elapsed.set(app, now - start);
            if (Exit.isSuccess(exit)) lastCompleted = now;
            else idleAtInterruption = now - lastCompleted;
          }),
        ),
      );
    });
  const targets: Array<AppId> = [];
  const unused = Effect.die("unexpected operation during discovery");
  const backend: McpBackend<Error> = {
    listSkills: () => unused,
    readSkill: () => unused,
    openSkill: () => unused,
    bundleSkills: () => unused,
    authorizeElicitation: () => unused,
    listApps: () => Effect.succeed(apps),
    listAccounts: () => Effect.succeed({}),
    listTools: ({ app }) => Effect.andThen(listing(app), unused),
    searchableTools: ({ app, accounts }) =>
      Effect.as(listing(app), {
        listing: `listing_${app}` as ToolSearchListing,
        version: `version_${app}` as VersionId,
        accounts: accounts ?? { app: {} },
        routers: [],
      }),
    searchTools: (input) =>
      Effect.sync(() => {
        targets.push(...input.targets.map(({ app }) => app));
        return { items: [], remaining: 0, missing: [] };
      }),
    callTool: () => unused,
    resumeInvocation: () => unused,
    findEventSubscription: () => unused,
    subscribeEvent: () => unused,
    unsubscribeEvent: () => unused,
  };
  return {
    apps,
    backend,
    elapsed,
    targets,
    peak: () => peak,
    active: () => active,
    idleAtInterruption: () => idleAtInterruption,
  };
};

tests(declarations, {
  "queued-apps-keep-their-budget": property(
    {
      apps: Schema.Int.check(Schema.isBetween({ minimum: discoveryConcurrency + 1, maximum: 40 })),
      millis: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: discoveryWaitMs - 1 })),
      stuck: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 39 }))),
    },
    ({ apps, millis, stuck: picked }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const stuck = picked === undefined || picked >= apps ? undefined : `app_${picked}`;
        const listings = backendOf(apps, (app) =>
          app === stuck ? Effect.never : clock.clock.sleep(Duration.millis(millis)),
        );
        const search = searchCatalog(listings.backend, { query: "anything" }).pipe(
          Effect.provideService(Clock.Clock, clock.clock),
        );
        const outlasted = clock
          .sleeping(millis)
          .pipe(
            Effect.andThen(clock.advance((apps + 1) * discoveryWaitMs * 2)),
            Effect.andThen(Effect.never),
          );
        const result = yield* Effect.raceFirst(search, outlasted);
        expect(listings.peak()).toBe(discoveryConcurrency);
        expect(listings.active()).toBe(0);
        expect(result.unavailableApps.map(({ app }) => app)).toEqual(
          stuck === undefined ? [] : [stuck],
        );
        for (const { app, reason } of result.unavailableApps) {
          const elapsed = listings.elapsed.get(app);
          expect(elapsed).toBeGreaterThanOrEqual(discoveryWaitMs);
          expect(listings.idleAtInterruption()).toBeGreaterThanOrEqual(discoveryIdleMs);
          expect(reason).toContain("AppDiscoveryTimedOut");
          expect(reason).toContain(`after ${elapsed}ms`);
        }
        expect(listings.targets.toSorted()).toEqual(
          listings.apps
            .map(({ id }) => id)
            .filter((id) => id !== stuck)
            .toSorted(),
        );
      }),
    {
      runs: 40,
      regressions: {
        ninth: { apps: 9, millis: 5_000, stuck: undefined },
        waves: { apps: 38, millis: 6_000, stuck: undefined },
        queuedTimeout: { apps: 9, millis: 6_000, stuck: 8 },
        recentProgress: { apps: 9, millis: 6_000, stuck: 0 },
      },
    },
  ),
  "caller-deadline-interrupts-discovery": property(
    { timeoutMs: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: discoveryWaitMs - 1 })) },
    ({ timeoutMs }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(0);
        const listings = backendOf(discoveryConcurrency + 1, () => Effect.never);
        const code = `return [${listings.apps.map(({ slug }) => `tools.${slug}`).join(",")}]`;
        const program = executeProgram(code)(
          listings.backend,
          { ...defaultMcpLimits, timeoutMs },
          clock.clock.sleep(Duration.millis(timeoutMs)),
          executionProgress(undefined),
        ).pipe(Effect.provideService(Clock.Clock, clock.clock));
        const advance = clock
          .sleeping(timeoutMs)
          .pipe(Effect.andThen(clock.advance(timeoutMs)), Effect.andThen(Effect.never));
        const result = yield* Effect.raceFirst(program, advance);
        expect(result.execution).toMatchObject({
          ok: false,
          error: { kind: "TimeoutExceeded" },
          toolCalls: [],
        });
        expect(result.unavailableApps).toEqual([]);
        expect(listings.active()).toBe(0);
        expect([...listings.elapsed.values()]).toEqual(Array(discoveryConcurrency).fill(timeoutMs));
      }),
    { runs: 10 },
  ),
});
