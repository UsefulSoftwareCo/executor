import { Effect, Exit, Result } from "effect";
import { AppId, OwnerId, type StorageError } from "../src/contracts/shared.ts";
import { makeSkillsPrefetch } from "../src/implementation/skill-prefetch.ts";

type Check = (app: AppId, loaded: object) => Effect.Effect<void, StorageError>;

export const checkLoaded = (input: { readonly loaded: number; readonly answered: number }) =>
  Effect.gen(function* () {
    const apps = Array.from({ length: input.loaded }, (_, index) => AppId.make(`app_${index}`));
    const { value, refused } = yield* makeSkillsPrefetch(
      undefined as unknown as Parameters<typeof makeSkillsPrefetch>[0],
      {
        authorizeAll: (_owner: OwnerId, states: ReadonlyArray<unknown>) =>
          Effect.succeed(states.slice(0, input.answered).map(() => Result.succeed(undefined))),
      } as unknown as Parameters<typeof makeSkillsPrefetch>[1],
    )({
      owner: OwnerId.make("owner_acme"),
      targets: [],
      allowed: (asked) => Effect.succeed(new Set(asked)),
      triesMillis: [1_000],
    });
    const { check } = value as { readonly check: Check };
    const passed = yield* Effect.forEach(
      apps,
      (app) => Effect.exit(check(app, { app: { id: app }, selections: [] })),
      { concurrency: "unbounded" },
    );
    return {
      passed: apps.filter((_app, index) => {
        const exit = passed[index];
        return exit !== undefined && Exit.isSuccess(exit);
      }),
      refused: [...refused],
    };
  });
