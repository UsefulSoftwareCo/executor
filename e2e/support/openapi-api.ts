import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { Effect, Layer, Ref } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";

export interface ReceivedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const listen = (
  handle: Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    never,
    HttpServerRequest.HttpServerRequest
  >,
) =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(HttpRouter.add("*", "/*", handle), {
        disableLogger: true,
        disableListenLog: true,
      }).pipe(
        Layer.provideMerge(NodeHttpServer.layer(createServer, { host: "127.0.0.1", port: 0 })),
      ),
    );
    const server = yield* HttpServer.HttpServer.pipe(Effect.provideContext(services));
    if (!("port" in server.address))
      return yield* Effect.die("The stand-in API requires a TCP listener");
    return `http://127.0.0.1:${server.address.port}`;
  });

const recorded = (received: Ref.Ref<ReadonlyArray<ReceivedRequest>>) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
    const entry = {
      method: request.method,
      url: request.url,
      headers: { ...request.headers },
      body,
    };
    yield* Ref.update(received, (all) => [...all, entry]);
    return entry;
  });

export const otherOrigin = Effect.gen(function* () {
  const received = yield* Ref.make<ReadonlyArray<ReceivedRequest>>([]);
  const url = yield* listen(
    Effect.flatMap(recorded(received), () => Effect.succeed(HttpServerResponse.text("elsewhere"))),
  );
  return { url, received: Ref.get(received) };
});

export const shopApi = (
  elsewhere: string,
  document?: (api: string) => unknown,
  declared?: string,
) =>
  Effect.gen(function* () {
    const served: { url?: string } = {};
    const token = `shop-${randomUUID()}`;
    const received = yield* Ref.make<ReadonlyArray<ReceivedRequest>>([]);
    const url = yield* listen(
      Effect.gen(function* () {
        const entry = yield* recorded(received);
        const path = new URL(entry.url, "http://api.test").pathname;
        if (path === "/openapi.json" && document !== undefined)
          return yield* HttpServerResponse.json(document(served.url ?? "")).pipe(Effect.orDie);
        if (entry.headers["authorization"] !== `Bearer ${token}`)
          return HttpServerResponse.text("no", { status: 401 });
        if (entry.method === "GET" && path === "/v1/customers")
          return yield* HttpServerResponse.json({
            data: [{ id: "cus_1", name: "Ada" }],
            query: new URL(entry.url, "http://api.test").search,
          }).pipe(Effect.orDie);
        if (entry.method === "POST" && path === "/v1/refunds")
          return yield* HttpServerResponse.json({ refunded: JSON.parse(entry.body) }).pipe(
            Effect.orDie,
          );
        if (path === "/v1/moved")
          return HttpServerResponse.empty({ status: 302, headers: { location: "/v1/customers" } });
        if (path === "/v1/away")
          return HttpServerResponse.empty({ status: 302, headers: { location: elsewhere } });
        if (path === "/v1/declared" && declared !== undefined)
          return HttpServerResponse.empty({ status: 302, headers: { location: declared } });
        if (path === "/v1/denied") return HttpServerResponse.text("denied", { status: 403 });
        return HttpServerResponse.text("not found", { status: 404 });
      }),
    );
    served.url = url;
    return { url, token, received: Ref.get(received) };
  });

export const declaredConflictMessage = "The record store changed while these records were read.";
export const declaredConflictRecovery = {
  action: "Read the records again.",
  instructions: "Read the current records and repeat the read once.",
};

export const declaredErrorApi = Effect.gen(function* () {
  const served: { url?: string } = {};
  const url = yield* listen(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const path = new URL(request.url, "http://api.test").pathname;
      if (path === "/openapi.json")
        return yield* HttpServerResponse.json({
          openapi: "3.1.0",
          info: { title: "Records", version: "1.0.0" },
          servers: [{ url: served.url ?? "" }],
          paths: {
            "/records": {
              get: {
                operationId: "ListRecords",
                summary: "List the records.",
                responses: {
                  "200": {
                    description: "The records.",
                    content: {
                      "application/json": { schema: { type: "array", items: { type: "string" } } },
                    },
                  },
                  "409": {
                    description: "The record store changed.",
                    content: {
                      "application/json": {
                        schema: { $ref: "#/components/schemas/RecordConflict" },
                      },
                    },
                  },
                },
              },
            },
          },
          components: {
            schemas: {
              RecordConflict: {
                title: "RecordConflict",
                type: "object",
                properties: {
                  message: { type: "string" },
                  recovery: {
                    type: "object",
                    properties: {
                      action: { type: "string" },
                      instructions: { type: "string" },
                    },
                  },
                },
                required: ["message"],
              },
            },
          },
        }).pipe(Effect.orDie);
      if (path === "/records")
        return yield* HttpServerResponse.json(
          { message: declaredConflictMessage, recovery: declaredConflictRecovery },
          { status: 409 },
        ).pipe(Effect.orDie);
      return HttpServerResponse.text("not found", { status: 404 });
    }),
  );
  served.url = url;
  return { url };
});
