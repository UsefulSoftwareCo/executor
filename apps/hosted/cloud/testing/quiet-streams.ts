import { setTimeout as sleep } from "node:timers/promises";
import { Deferred, Effect, Exit, Fiber, Schema, Stream } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { idleSubscription } from "../../../../packages/mcp/testing/idle-subscription.ts";
import { QuietStreamShares } from "../src/contracts/quiet-streams.ts";
import { keepOpenWithoutSession, quietStreamsFor } from "../src/implementation/mcp-quiet-stream.ts";
import { startSessionServer } from "./client-left/session-server.ts";
import { startGateway } from "./client-left/workerd.ts";
import { productionFlags } from "./production-workers.ts";

export const listening = "subscriptions/listen";
export const keepAlive = ": keep-alive\n\n";
export const changed = 'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n';
export const failed = 'data: {"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"lost"}}\n\n';

export const acknowledgement = Effect.map(idleSubscription(false, []), ({ first }) => first);

export const rewritten = (
  event: string,
  subscriptionId: string | number,
  notifications: Readonly<Record<string, unknown>>,
) => {
  const { params, ...message } = JSON.parse(event.slice("data: ".length));
  return `data: ${JSON.stringify({
    ...message,
    params: {
      _meta: { ...params._meta, "io.modelcontextprotocol/subscriptionId": subscriptionId },
      notifications,
    },
  })}\n\n`;
};

export const gatewayWithSessionServer = Effect.gen(function* () {
  const acknowledged = yield* acknowledgement;
  const flags = yield* productionFlags("Api");
  const server = yield* Effect.acquireRelease(
    Effect.promise(() => startSessionServer(acknowledged)),
    ({ stop }) => Effect.promise(stop),
  );
  const gateway = yield* Effect.acquireRelease(
    Effect.promise(() => startGateway(flags, server.port)),
    (running) => Effect.promise(() => running.stop()),
  );
  const within15Seconds = async (reached: () => boolean | Promise<boolean>) => {
    for (let waited = 0; waited < 300; waited += 1) {
      if (await reached()) return true;
      await sleep(50);
    }
    return false;
  };
  const until = async (what: string, reached: () => boolean | Promise<boolean>) => {
    if (!(await within15Seconds(reached))) throw new Error(`Waited 15 seconds in vain: ${what}`);
  };
  const clients: Array<{ readonly leave: () => Promise<void> }> = [];
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => Promise.all(clients.map(({ leave }) => leave()))),
  );
  const ask = async (method: string, id: number) => {
    const client = await gateway.listens({
      jsonrpc: "2.0",
      id,
      method,
      params: { name: "holds on" },
    });
    clients.push(client);
    return client;
  };
  const closes = async () =>
    (await gateway.closed()).filter((close) => close["rpc.method"] === listening);

  return {
    acknowledged,
    listens: Effect.promise(async () => {
      const listener = await ask(listening, 1);
      await until("the listener is acknowledged", () => listener.received.text !== "");
      return { listener, sessionLetGo: await within15Seconds(() => server.held() === 0) };
    }),
    sessionServerDies: (listener: Awaited<ReturnType<typeof ask>>) =>
      Effect.promise(async () => {
        const call = await ask("tools/call", 2);
        await until("the call is kept alive", () => call.received.text.endsWith(keepAlive));
        const heldDuringCall = server.held();
        server.loseConnections();
        await until("the call ends", () => !call.received.open);
        const before = listener.received.text.length;
        await until("the listener is kept alive", () => listener.received.text.length > before);
        const received = { ...listener.received };
        await listener.leave();
        await until("the gateway records the close", async () => (await closes()).length > 0);
        return { heldDuringCall, call: call.received, listener: received, closes: await closes() };
      }),
  };
});

const split = (text: string, size: number) => {
  const bytes = new TextEncoder().encode(text);
  return Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) =>
    bytes.slice(index * size, (index + 1) * size),
  );
};

export const isSetting = Schema.is(QuietStreamShares);
export const covering = quietStreamsFor;
const everyone = quietStreamsFor("*=100");

export const throughTheGateway = (
  method: string,
  parts: ReadonlyArray<string>,
  size: number,
  together: number,
  breaks = false,
) =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    const answer = HttpServerResponse.stream(
      Stream.fromIterable(split(parts.join(""), size)).pipe(
        Stream.rechunk(together),
        Stream.concat(breaks ? Stream.fail("the session is gone") : Stream.empty),
        Stream.ensuring(Deferred.succeed(released, undefined)),
      ),
      { contentType: "text/event-stream" },
    );
    const kept = everyone(method, undefined, undefined) ? keepOpenWithoutSession(answer) : answer;
    const { body } = kept;
    if (!(body instanceof HttpBody.Stream)) return yield* Effect.die("the answer has no stream");
    const decoder = new TextDecoder();
    let text = "";
    const reading = yield* Effect.forkChild(
      Stream.runForEach(body.stream, (chunk) =>
        Effect.sync(() => (text += decoder.decode(chunk, { stream: true }))),
      ),
      { startImmediately: true },
    );
    yield* Deferred.await(released);
    yield* TestClock.adjust("1 hour");
    const ended = reading.pollUnsafe();
    yield* Fiber.interrupt(reading);
    return {
      text,
      open: ended === undefined,
      broke: ended !== undefined && Exit.isFailure(ended),
    };
  });
