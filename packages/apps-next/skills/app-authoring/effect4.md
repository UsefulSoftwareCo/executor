# Effect 4 for someone who learned Effect 3

Apps are written against `effect` 4.1.6. These are the differences that break
a first compile. Nothing here is specific to Executor.

A name that is gone fails the deploy as `Schema12.pattern is not a function`:
the bundler adds the number, so look for `Schema.pattern` in your code. `tsc`
names the line.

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

## Names, old → new

- `Effect.catchAll`, `catchAllCause` → `Effect.catch`, `Effect.catchCause` (`catchTag`, `catchTags` as before)
- `Effect.catchAllDefect`, `catchSome` → `Effect.catchDefect`, `Effect.catchIf`
- `Effect.either` → `Effect.result`, a `Result`
- `Effect.zipRight` → `Effect.andThen`
- `Effect.async` → `Effect.callback`
- `Effect.fork`, `forkDaemon` → `Effect.forkChild`, `Effect.forkDetach` (neither outlives a request)
- `Effect.timeoutFail`, `timeoutTo` → `Effect.timeoutOrElse({ duration, orElse })`
- `Effect.if`, `Effect.unless` → plain `if`
- `Effect.dieMessage("…")` → `Effect.die(new Error("…"))`
- `Effect.Service`, `Effect.Tag`, `Context.Tag` → `Context.Service` (below)
- `Layer.scoped`, `Layer.unwrapEffect` → `Layer.effect`, `Layer.unwrap`
- `Option.fromNullable` → `Option.fromNullishOr`
- `Order.number`, `Order.string`, `Order.reverse` → `Order.Number`, `Order.String`, `Order.flip`
- `Config.string`, `number`, `integer`, `redacted` → `Config.String("X")`, `Config.Number`, `Config.Int`, `Config.Redacted`
- `Cron.unsafeParse`, `DateTime.unsafeNow` → `Cron.parseUnsafe`, `DateTime.nowUnsafe`: `Unsafe` is now the ending (`HttpServerResponse.jsonUnsafe`)
- `Secret` → `Redacted`
- `HttpApiBuilder.api(Api)` → `HttpApiBuilder.layer(Api)`
- `HttpApiEndpoint.get("x", "/x").addSuccess(S)` → `HttpApiEndpoint.get("x", "/x", { params, query, payload, success, error })`

## Services

- A service is a class: `class Db extends Context.Service<Db, Shape>()("my-app/Db") {}`.
  Read it with `yield* Db`. A service with a default is a `Context.Reference`.
- `Effect.serviceOption(X)` gives an `Option` when the service may be absent.

## Schema, old → new

- `S.pipe(Schema.pattern(r))`, `minLength(n)`, `int()` → `S.check(Schema.isPattern(r))`, `Schema.isMinLength(n)`, `Schema.isInt()`
- `Schema.positive()`, `between(1, 5)` → `Schema.isGreaterThan(0)`, `Schema.isBetween({ minimum: 1, maximum: 5 })`
- `Schema.filter(f)` → `S.check(Schema.makeFilter(f))`
- `Schema.Union(A, B)`, `Schema.Tuple(A, B)` → `Schema.Union([A, B])`, `Schema.Tuple([A, B])`
- `Schema.Literal("a", "b")` → `Schema.Literals(["a", "b"])`
- `Schema.optionalWith(S, { default })` → `S.pipe(Schema.withDecodingDefaultKey(Effect.succeed(x)))`
- `S.annotations({ … })` → `S.annotate({ … })`
- `S.pick("a")`, `S.omit("a")` → `S.mapFields(Struct.pick(["a"]))`, `S.mapFields(Struct.omit(["a"]))`
- `Schema.decodeUnknown`, `Schema.encode` → `Schema.decodeUnknownEffect`, `Schema.encodeEffect` (`…Sync` as before)
- `Schema.parseJson(S)` → `Schema.fromJsonString(S)`
- `Schema.transform(A, B, { … })` → `A.pipe(Schema.decodeTo(B, { decode, encode }))`, each a `SchemaGetter.transform(f)`

- `Schema.TaggedError<E>()("E", { message: Schema.String })` for errors.
- `Schema.optionalKey(S)` for an optional field.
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
