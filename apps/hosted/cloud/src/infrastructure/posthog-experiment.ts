import { Resource } from "alchemy";
import * as Provider from "alchemy/Provider";
import { Effect, Layer } from "effect";

interface RetiredProps {
  readonly projectId: number;
}
interface RetiredAttributes extends RetiredProps {
  readonly id: number;
}
export type PostHogHeroExperiment = Resource<
  "Executor.PostHogHeroExperiment",
  RetiredProps,
  RetiredAttributes
>;
export const PostHogHeroExperiment = Resource<PostHogHeroExperiment>(
  "Executor.PostHogHeroExperiment",
);
export type PostHogExperiment = Resource<
  "Executor.PostHogExperiment",
  RetiredProps,
  RetiredAttributes
>;
export const PostHogExperiment = Resource<PostHogExperiment>("Executor.PostHogExperiment");

// external: Alchemy fails a plan on a state row whose resource type has no registered provider, even a retained row it only drops; the hero and onboarding experiment rows were retained, so the next deploy drops them without calling these.
export const retiredExperimentProviders = () =>
  Layer.mergeAll(
    Provider.succeed(PostHogHeroExperiment, {
      reconcile: () => Effect.die("The hero experiment is retired; do not declare it"),
      delete: () => Effect.void,
    }),
    Provider.succeed(PostHogExperiment, {
      reconcile: () => Effect.die("The onboarding experiments are retired; do not declare them"),
      delete: () => Effect.void,
    }),
  );
