import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Cause, ConfigProvider, Effect, Exit, Layer } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import * as Testing from "../../src/testing.ts";
import { variants } from "./index.ts";

const upstream = process.env.SKILLS_GITHUB ?? "";
const tokens: Record<string, string> = JSON.parse(process.env.SKILLS_TOKENS ?? "{}");
const settings = { github_api: upstream };
const chosen = process.env.SKILLS_APP ?? "public";
const variant = Object.entries(variants).find(([name]) => name === chosen)?.[1];
if (variant === undefined) throw new Error(`No skills test app named ${chosen}`);
const { app, Mcp } = variant;

const asRequest = (incoming: IncomingMessage, body: Buffer) =>
  new Request(`http://app.test${incoming.url ?? "/"}`, {
    method: incoming.method ?? "GET",
    headers: Object.entries(incoming.headers).flatMap(([name, value]) =>
      value === undefined
        ? []
        : [[name, Array.isArray(value) ? value.join(", ") : value] as [string, string]],
    ),
    ...(body.byteLength === 0 ? {} : { body: new Uint8Array(body) }),
  });

const answer = async (outgoing: ServerResponse, response: Response) => {
  outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
};

const serve = Effect.gen(function* () {
  const started = yield* Effect.exit(
    Testing.make(app, {
      settings,
      tokens,
      print: "all",
    }),
  );
  if (Exit.isFailure(started)) {
    console.log(JSON.stringify({ startFailure: Cause.pretty(started.cause).split("\n")[0] ?? "" }));
    return;
  }
  const tested = started.value;
  const services = yield* Effect.context<never>();
  const withoutCaller = HttpRouter.toWebHandler(
    Mcp.pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(KeyValueStore.layerMemory),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(settings))),
    ),
    { disableLogger: true },
  );
  yield* Effect.addFinalizer(() => Effect.promise(withoutCaller.dispose));
  const server = createServer((incoming, outgoing) => {
    const chunks: Array<Buffer> = [];
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
    incoming.on("end", () => {
      const request = asRequest(incoming, Buffer.concat(chunks));
      const member = incoming.headers["x-test-member"];
      const advance = /^\/test\/advance\/(\d+)$/u.exec(incoming.url ?? "");
      const handled =
        advance !== null
          ? Effect.runPromiseWith(services)(
              Effect.as(tested.advance(Number(advance[1])), new Response("advanced")),
            )
          : typeof member === "string"
            ? Effect.runPromise(tested.fetch(request, { as: member }))
            : withoutCaller.handler(request);
      void handled.then((response) => answer(outgoing, response));
    });
  });
  yield* Effect.callback<void>((resume) => {
    server.listen(0, "127.0.0.1", () => resume(Effect.void));
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
  const address = server.address();
  console.log(
    JSON.stringify({ port: typeof address === "object" && address !== null ? address.port : 0 }),
  );
  return yield* Effect.never;
});

await Effect.runPromise(serve.pipe(Effect.scoped, Effect.provide(TestClock.layer())));
