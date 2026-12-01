import { Effect, type Tracer } from "effect";

export type Owner = "executor" | "app" | "upstream" | "person" | "lease" | "background";

export const owned =
  (owner: Owner, name: string, options?: Tracer.SpanOptionsNoTrace) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.withSpan(name, {
        ...options,
        attributes: { ...options?.attributes, "executor.owner": owner },
      }),
    );

export const invocationFetch = (_signal: AbortSignal) =>
  Effect.die(
    new Error(
      "An invocation's fetch belongs to today's app format; OpenApi.tools sends with its http option",
    ),
  ) as Effect.Effect<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>;
