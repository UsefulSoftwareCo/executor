import { Context, Effect, Layer, Scope } from "effect";

/**
 * The services an effect is built with, without the build's own `Scope` and memo map, so
 * that an effect provided with them later takes those from the request it runs in.
 */
export const residentContext = <R>() =>
  Effect.map(Effect.context<R>(), Context.omit(Scope.Scope, Layer.CurrentMemoMap));
