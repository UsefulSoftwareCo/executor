# Effect 4 for someone who learned Effect 3

Apps are written against `effect` 4.1.6. These are the differences that break
a first compile. Nothing here is specific to Executor.

## Imports moved into `effect`

| Effect 3                                                            | Effect 4                                                                                                       |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `@effect/platform` `HttpRouter`, `HttpServerResponse`, `HttpClient` | `effect/http`                                                                                                  |
| `@effect/platform` `HttpApi*`                                       | `effect/http-api`                                                                                              |
| `@effect/platform` `FileSystem`, `KeyValueStore`                    | `FileSystem` from `effect`; `KeyValueStore` from `effect/persistence`                                          |
| `@effect/sql`                                                       | `effect/sql` (`SqlClient`, `Migrator`)                                                                         |
| `@effect/ai`                                                        | `effect/ai` (`McpServer`, `McpSchema`, `McpProtocol`, `Tool`, `Toolkit`)                                       |
| `@effect/cluster`, `@effect/workflow`                               | `effect/cluster` (`ClusterCron`), `effect/workflow` (`Workflow`, `Activity`, `DurableClock`, `WorkflowEngine`) |
| `TestClock` from `effect`                                           | `effect/testing`                                                                                               |

## Names

- Unsafe variants are suffixed: `Cron.parseUnsafe`, `DateTime.nowUnsafe`,
  `HttpServerResponse.jsonUnsafe` (Effect 3: `unsafeParse`, `unsafeNow`).
- `Config` constructors are capitalised: `Config.String("X")`,
  `Config.Number`, `Config.Redacted`.
- Errors: `Effect.catch` and `Effect.catchCause` (not `catchAll`,
  `catchAllCause`); `Effect.catchTag` as before.
- `Redacted` replaces `Secret`. `Cause.hasInterruptsOnly`, `Cause.pretty`.

## Services

- A service is a class: `class Db extends Context.Service<Db, Shape>()("my-app/Db") {}`.
  Read it with `yield* Db`. A service with a default is a `Context.Reference`.
- `Effect.serviceOption(X)` gives an `Option` when the service may be absent.

## Schema

- `Schema.TaggedError<E>()("E", { message: Schema.String })` for errors.
- `Schema.optionalKey(S)` for an optional field; `Schema.Literals(["a", "b"])`
  for several literals; `Schema.fromJsonString(S)` (not `parseJson`).
- For numbers in a tool's result use `Schema.Finite`: `Schema.Number`
  admits `"Infinity"` and `"NaN"` in its JSON Schema.

## Layers

- `Layer<in ROut, out E, out RIn>`: the output is the contravariant one. A
  type that accepts any Layer is `Layer.Layer<never, unknown, unknown>`.
- Routes are Layers: `HttpRouter.add("GET", "/path", handler)`, merged with
  `Layer.mergeAll`. Path parameters come from `HttpRouter.params`.

## Values

- `KeyValueStore.get` returns `string | undefined`, not an `Option`.
- Durations can be strings: `"10 seconds"`, `"1 day"`.
- `Stream.fromReadableStream({ evaluate, onError })`.
