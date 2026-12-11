import { Effect, Option } from "effect";
import type { ProductId } from "../contracts/products.ts";
import { closure, resolveKeys, storedOf, type Resolved } from "./engine.ts";
import type { SourceTree } from "./inputs.ts";
import type { Recipe } from "./recipe.ts";

export interface DecisionScope<Job extends string> {
  readonly release: ReadonlyArray<ProductId>;
  readonly jobs: Readonly<Record<Job, ReadonlyArray<ProductId>>>;
  readonly problems: ReadonlyArray<string>;
}

export interface Decided<Job extends string> {
  readonly release: ReadonlyArray<ProductId>;
  readonly jobs: Readonly<Record<Job, ReadonlyArray<ProductId>>>;
}

const mapJobs = <Job extends string, A, B>(
  jobs: Readonly<Record<Job, A>>,
  f: (value: A, job: Job) => B,
): Readonly<Record<Job, B>> =>
  Object.fromEntries(
    (Object.entries(jobs) as Array<[Job, A]>).map(([job, value]) => [job, f(value, job)]),
  ) as Record<Job, B>;

export const decisionScope = <Job extends string>(
  recipes: ReadonlyMap<ProductId, Recipe>,
  release: ReadonlyArray<ProductId>,
  jobs: Readonly<Record<Job, ReadonlyArray<ProductId>>>,
): DecisionScope<Job> => {
  const ordered = closure(recipes, release).map((recipe) => recipe.id);
  const planned = new Set(ordered);
  const jobOrders = mapJobs(jobs, (products) =>
    closure(recipes, products).map((recipe) => recipe.id),
  );
  const problems = (Object.entries(jobOrders) as Array<[Job, ReadonlyArray<ProductId>]>).flatMap(
    ([job, ids]) =>
      ids
        .filter((id) => !planned.has(id))
        .map(
          (id) =>
            `the ${job} job builds ${id}, which no release product needs, so the release's one plan cannot decide it`,
        ),
  );
  return { release: ordered, jobs: jobOrders, problems };
};

export const neededIn = <Job extends string>(
  scope: DecisionScope<Job>,
  missing: ReadonlySet<ProductId>,
): Decided<Job> => ({
  release: scope.release.filter((id) => missing.has(id)),
  jobs: mapJobs(scope.jobs, (ids) => ids.filter((id) => missing.has(id))),
});

export interface DecisionRequest<Job extends string> {
  readonly recipes: ReadonlyMap<ProductId, Recipe>;
  readonly source: SourceTree;
  readonly version: string;
  readonly release: ReadonlyArray<ProductId>;
  readonly jobs: Readonly<Record<Job, ReadonlyArray<ProductId>>>;
}

export const decisionKeys = <Job extends string>(request: DecisionRequest<Job>) =>
  Effect.gen(function* () {
    const scope = decisionScope(request.recipes, request.release, request.jobs);
    if (scope.problems.length > 0)
      return yield* Effect.die(
        new Error(`Cannot decide the release: ${scope.problems.join("; ")}`),
      );
    const resolved = yield* resolveKeys(
      request.source,
      closure(request.recipes, request.release),
      request.version,
    );
    return { scope, items: [...resolved.values()] };
  });

export const decideStored = <Job extends string>(
  scope: DecisionScope<Job>,
  items: ReadonlyArray<Resolved>,
) =>
  Effect.gen(function* () {
    const stored = yield* storedOf(items);
    const missing = new Set(
      items
        .filter((_, index) => Option.isNone(stored[index] ?? Option.none()))
        .map((item) => item.recipe.id),
    );
    return neededIn(scope, missing);
  });

export const decideProducts = <Job extends string>(request: DecisionRequest<Job>) =>
  decisionKeys(request).pipe(Effect.flatMap(({ scope, items }) => decideStored(scope, items)));
