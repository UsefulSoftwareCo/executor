import { createServer } from "node:http";
import { Effect, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { StackContext } from "alchemy/StackContext";
import { ResumeAppDomains } from "../src/infrastructure/app-domain-lifecycle.ts";

const asked: Record<string, number> = {};

const server = createServer((request, response) => {
  const kind = (request.url ?? "").split("/")[1] ?? "";
  asked[kind] = (asked[kind] ?? 0) + 1;
  if (kind === "tagged") {
    response.writeHead(503, { "content-type": "application/json" });
    response.end(JSON.stringify({ failure: "CoordinatorUnreachable" }));
    return;
  }
  if (kind === "garbled") {
    response.writeHead(503, { "content-type": "text/plain" });
    response.end("upstream connect error or disconnect/reset before headers");
    return;
  }
  response.writeHead(204);
  response.end();
});

const resumed = (origin: string) =>
  Effect.gen(function* () {
    const input = {
      origin,
      secret: Redacted.make("d".repeat(64)),
      deployment: "deployment-hash",
      controller: "controller-hash",
    } as never;
    const stack = { name: "lifecycle", stage: "test", resources: {}, actions: {} } as never;
    yield* ResumeAppDomains(input).pipe(Effect.provideService(StackContext, stack));
    const action = (stack as { readonly actions: Record<string, { Run: (input: never) => never }> })
      .actions["ResumeAppDomains"];
    if (action === undefined) return yield* Effect.die(new Error("the action did not register"));
    return yield* (action.Run(input) as Effect.Effect<unknown, { readonly message: string }>).pipe(
      Effect.as("resumed"),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
  }).pipe(Effect.provide(FetchHttpClient.layer));

const program = Effect.gen(function* () {
  const port = yield* Effect.callback<number>((resume) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resume(Effect.succeed(typeof address === "object" && address !== null ? address.port : 0));
    });
  });
  const base = `http://127.0.0.1:${port}`;
  const [tagged, garbled, answered] = yield* Effect.all(
    [resumed(`${base}/tagged`), resumed(`${base}/garbled`), resumed(`${base}/answered`)],
    { concurrency: "unbounded" },
  );
  return { tagged, garbled, answered, asked };
});

Effect.runPromise(program.pipe(Effect.timeout("90 seconds"))).then(
  (result) => {
    console.log(JSON.stringify(result));
    process.exit(0);
  },
  (error) => {
    console.error(String((error as Error)?.stack ?? error).slice(0, 3000));
    process.exit(1);
  },
);
