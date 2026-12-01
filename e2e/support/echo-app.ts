import { Schema } from "effect";

export const echoApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Session } from "apps"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/echo", Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const user = yield* Session.current.pipe(
      Effect.map((session) => session.user.id),
      Effect.orElseSucceed(() => null)
    )
    return HttpServerResponse.jsonUnsafe({ headers: request.headers, user })
  }))
)
`,
  },
];
export const Echo = Schema.Struct({
  headers: Schema.Record(Schema.String, Schema.String),
  user: Schema.NullOr(Schema.String),
});

export const methodsApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Access } from "apps"
import { Effect, Layer, Stream } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"

export const access = Access.declare({ public: ["/open"] })

const answer = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const bytes = yield* request.stream.pipe(
    Stream.runFold(() => 0, (total, chunk) => total + chunk.length)
  )
  return HttpServerResponse.jsonUnsafe({ method: request.method, bytes }, { status: 207 })
})

const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const

export const app = Layer.mergeAll(
  ...methods.flatMap((method) => [
    HttpRouter.add(method, "/open", answer),
    HttpRouter.add(method, "/closed", answer)
  ])
)
`,
  },
];

export const Answered = Schema.Struct({ method: Schema.String, bytes: Schema.Number });
export const TABLE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
