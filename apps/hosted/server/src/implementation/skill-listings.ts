import type { SkillBundleOptions } from "@executor-js/mcp";
import {
  invocationEntries,
  sameAccounts,
  SkillsPrefetch,
  type AppAccounts,
  type AppId,
  type AppSkillInputs,
  type PrefetchHost,
  type SkillsPrefetched,
  type StorageError,
} from "@executor-js/sdk/core";
import { within } from "@executor-js/utils/within";
import { Effect, Exit } from "effect";
import { HostedExecutor } from "../contracts/executor.ts";
import {
  CurrentListedConnection,
  type ListedConnection,
  ReadSkillsAlone,
  sharedReadTriesMillis,
} from "../contracts/skills.ts";
import { currentOwner } from "./access.ts";
import { authorizeApp } from "./authorization.ts";
import { bundleAppSkills } from "./skills.ts";

type Prefetch = Parameters<PrefetchHost["skills"]>[0];
type TargetsFor = (apps: ReadonlySet<AppId>) => Effect.Effect<Prefetch["targets"], StorageError>;

export const skillListings = <E, R>(from: {
  readonly targetsAsListed: TargetsFor;
  readonly targetsNow: TargetsFor;
  readonly prefetch: (input: Omit<Prefetch, "owner">) => Effect.Effect<SkillsPrefetched, E, R>;
}) => {
  const readTogether = (
    apps: ReadonlyArray<AppId>,
    targetsFor: TargetsFor,
    connection: ListedConnection,
  ) =>
    Effect.gen(function* () {
      const targets = yield* within(targetsFor(new Set(apps)), sharedReadTriesMillis);
      if (targets === undefined) return undefined;
      const unchanged = (apps: ReadonlyArray<AppId>) =>
        Effect.gen(function* () {
          const still = new Set(apps);
          const linked = targets.filter(
            ({ app, accounts }) => still.has(app) && invocationEntries(accounts).length > 0,
          );
          if (linked.length === 0) return still;
          const now = yield* from.targetsNow(new Set(linked.map(({ app }) => app)));
          for (const { app, accounts } of linked) {
            const live = now.find((target) => target.app === app);
            if (live === undefined || !sameAccounts(live.accounts, accounts)) still.delete(app);
          }
          return still;
        });
      const read = from.prefetch({
        targets,
        allowed: (apps, running) =>
          Effect.map(
            Effect.all(
              [
                unchanged(apps),
                running.length > 0 ? connection.unchangedNow : Effect.succeed(true),
              ],
              { concurrency: "unbounded" },
            ),
            ([still, connected]) => {
              if (!connected) for (const app of running) still.delete(app);
              return still;
            },
          ),
        triesMillis: sharedReadTriesMillis,
      });
      const [prefetched] = yield* Effect.all(
        [within(read, sharedReadTriesMillis), connection.unchangedLately],
        { concurrency: "unbounded" },
      );
      return prefetched && { targets, prefetched };
    });
  let together: ReturnType<typeof readTogether> | undefined;
  return {
    bundle: (input: Omit<typeof AppSkillInputs.list.Type, "owner">, options?: SkillBundleOptions) =>
      Effect.gen(function* () {
        const connection = yield* CurrentListedConnection;
        if (options?.listedTogether === undefined || connection === undefined)
          return yield* bundleAppSkills(input, options);
        together ??= yield* Effect.cached(
          readTogether(options.listedTogether, from.targetsAsListed, connection),
        );
        const { skills } = yield* Effect.flatten(HostedExecutor);
        let reads = yield* together;
        let tried: AppAccounts | undefined;
        while (true) {
          const target = reads?.targets.find(({ app }) => app === input.app);
          if (
            reads === undefined ||
            target === undefined ||
            target.version !== input.version ||
            (tried !== undefined && sameAccounts(tried, target.accounts)) ||
            !(yield* connection.unchangedLately)
          )
            return yield* new ReadSkillsAlone();
          yield* authorizeApp(input.app);
          tried = target.accounts;
          const bundled = yield* skills
            .bundle({ ...input, owner: yield* currentOwner, accounts: tried }, options)
            .pipe(Effect.provideService(SkillsPrefetch, reads.prefetched), Effect.exit);
          if (Exit.isSuccess(bundled) || !reads.prefetched.refused.has(input.app))
            return yield* bundled;
          if (!(yield* connection.unchangedLately)) return yield* new ReadSkillsAlone();
          reads = yield* readTogether([input.app], from.targetsNow, connection);
        }
      }),
  };
};
