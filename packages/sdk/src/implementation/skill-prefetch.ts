import { Effect, Result } from "effect";
import { sameAccounts } from "../contracts/apps.ts";
import { CurrentActor } from "../contracts/executor.ts";
import { type AppId, StorageError } from "../contracts/shared.ts";
import type { AppSkillInputs } from "../contracts/skills.ts";
import { type PrefetchHost, SkillsPrefetch } from "../contracts/tools.ts";
import { type Query, query } from "./database.ts";
import type { Declarations } from "./declarations.ts";
import { gathered } from "./gathered.ts";
import {
  type InvocationSnapshot,
  type PrefetchTarget,
  readTargets,
  type SnapshotReads,
} from "./tools.ts";

type Loaded = Pick<InvocationSnapshot, "app" | "selections">;
interface Prefetched {
  readonly actor: string | undefined;
  readonly targets: ReadonlyArray<PrefetchTarget>;
  readonly readsOf: (target: PrefetchTarget) => SnapshotReads;
  readonly check: (app: AppId, loaded: Loaded | undefined) => Effect.Effect<void, StorageError>;
}

export const makeSkillsPrefetch =
  (db: Query, declarations: Declarations): PrefetchHost["skills"] =>
  ({ owner, targets, allowed, triesMillis }) =>
    Effect.gen(function* () {
      const readsOf = yield* readTargets(db, owner, targets);
      const refused = new Set<AppId>();
      const sameCredentials = (apps: ReadonlyArray<AppId>) =>
        Effect.gen(function* () {
          const read = targets.flatMap((target) => {
            const { rows } = readsOf(target).accounts;
            return apps.includes(target.app) && Result.isSuccess(rows)
              ? [{ app: target.app, accounts: rows.success }]
              : [];
          });
          const ids = new Set(read.flatMap(({ accounts }) => accounts.map(({ id }) => id)));
          const now =
            ids.size === 0
              ? []
              : yield* query(() =>
                  db.findMany("accounts", {
                    select: ["id", "credentialGeneration"],
                    where: (b) => b("id", "in", [...ids]),
                  }),
                );
          const generations = new Map(now.map((row) => [row.id, row.credentialGeneration]));
          return new Set(
            read.flatMap(({ app, accounts }) =>
              accounts.every((row) => generations.get(row.id) === row.credentialGeneration)
                ? app
                : [],
            ),
          );
        });
      const passes = yield* gathered(
        (asked: ReadonlyArray<{ readonly app: AppId; readonly loaded: Loaded | undefined }>) => {
          const loads = asked.flatMap(({ loaded }) => loaded ?? []);
          const running = asked.flatMap(({ app, loaded }) => (loaded ? [] : app));
          return Effect.map(
            Effect.all(
              [
                declarations.authorizeAll(owner, loads),
                allowed(
                  asked.map(({ app }) => app),
                  running,
                ),
                sameCredentials(running),
              ],
              { concurrency: "unbounded" },
            ),
            ([checks, still, unreplaced]) =>
              asked.map(({ app, loaded }) => {
                if (!still.has(app)) return false;
                if (loaded === undefined) return unreplaced.has(app);
                const check = checks[loads.indexOf(loaded)];
                return check !== undefined && Result.isSuccess(check);
              }),
          );
        },
        triesMillis,
      );
      const value: Prefetched = {
        actor: yield* CurrentActor,
        targets,
        readsOf,
        check: (app, loaded) =>
          Effect.flatMap(passes({ app, loaded }), (passed) => {
            if (passed) return Effect.void;
            refused.add(app);
            return Effect.fail(new StorageError());
          }),
      };
      return { owner, refused, value };
    });

export const skillsReadAhead = (input: typeof AppSkillInputs.list.Type) =>
  Effect.gen(function* () {
    const prefetched = yield* SkillsPrefetch;
    if (prefetched === undefined || prefetched.owner !== input.owner) return undefined;
    const { actor, targets, readsOf, check } = prefetched.value as Prefetched;
    const target = targets.find(({ app }) => app === input.app);
    return target === undefined ||
      actor !== (yield* CurrentActor) ||
      input.version !== target.version ||
      input.accounts === undefined ||
      !sameAccounts(target.accounts, input.accounts)
      ? undefined
      : {
          reads: readsOf(target),
          check: (loaded?: Loaded) => check(input.app, loaded),
        };
  });
