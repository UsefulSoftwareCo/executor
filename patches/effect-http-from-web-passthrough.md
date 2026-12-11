# HTTP `fromWeb` pass-through patch

`HttpServerResponse.fromWeb` unconditionally wraps a Web `Response`'s `ReadableStream` in
`Stream.fromReadableStream`, and `HttpEffect.scopeTransferToStream` + `HttpServerResponse.toWeb`
then wrap that Effect `Stream` in `Stream.onExit` and `Stream.toReadableStreamWith`. Proxying a
Web `Response` through an Effect HTTP server (such as `AppData`'s outbound credential proxy) paid
a full JS `ReadableStream` -> Effect `Stream` -> JS `ReadableStream` round-trip on every response
body instead of letting the runtime pipe the original stream directly.

`effect@4.1.4.patch` changes `http/HttpServerResponse.ts` and `http/HttpEffect.ts` (and their
`dist/` builds):

- `HttpServerResponse.fromWeb` keeps creating an `HttpBody.Stream` (so `NodeHttpServer`,
  `toClientResponse`, and callers reading `body.stream` are unchanged) and attaches the original
  `response.body` under a non-enumerable `Symbol.for("effect/http/HttpServerResponse/webStream")`.
- `HttpEffect.scopeTransferToStream` returns a `fromWeb` response unchanged when the current
  request `Scope` has no finalizers, avoiding `Stream.onExit` and scope ejection when no resource
  depends on stream completion. When the request scope holds a finalizer, it falls back to wrapping
  `body.stream` in a fresh `HttpBody.Stream` (without the symbol) so scoped cleanup still waits for
  the body.
- `HttpServerResponse.toWeb` passes the attached Web `ReadableStream` straight into `new Response`
  when present, and cancels it when `withoutBody` omits the body.

Drop the patch when upstream carries `fromWeb` -> `toWeb` stream pass-through.
