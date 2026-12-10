import { Accounts, McpServer, Provider } from "apps";
import { DateTime, Effect, FileSystem, Layer, Schema, Stream } from "effect";
import { McpProtocol } from "effect/ai";
import { ClusterSchema, DeliverAt, Entity } from "effect/cluster";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Rpc } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { env } from "cloudflare:workers";

const Mode = Schema.Literals(["fetch", "files"]);
type Mode = typeof Mode.Type;

class LaterPayload extends Schema.Class<LaterPayload>("LaterPayload")({
  at: Schema.Number,
  to: Schema.String,
}) {
  [DeliverAt.symbol]() {
    return DateTime.makeUnsafe(this.at);
  }
}

const Spender = Entity.make("Spender", [
  Rpc.make("Spend", { payload: { mode: Mode, to: Schema.String, request: Schema.String } }),
  Rpc.make("Later", { payload: LaterPayload }),
]).annotateRpcs(ClusterSchema.Persisted, true);

const Service = Provider.apiKey({ name: "Service", label: "API key", hosts: ["service.example"] });
export const accounts = Accounts.declare({ user: { service: Service }, app: {} });

export const Noted = McpServer.event("spender.noted", {
  description: "The spender noted something.",
  payload: Schema.Struct({ n: Schema.Number }),
});

const Events = McpServer.events(Noted).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "spender",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const HookPlan = Schema.fromJsonString(
  Schema.Struct({
    to: Schema.String,
    checks: Schema.Number,
    fail: Schema.Boolean,
    waitMs: Schema.Number,
  }),
);

const send = (address: string) =>
  Effect.tryPromise(async () => {
    const response = await fetch(address);
    await response.arrayBuffer();
  });

const check = Effect.flatMap(Effect.service(FileSystem.FileSystem), (fs) => fs.exists("/spent"));

const spendOnce = (mode: Mode, to: string, copy: string, sent: number) =>
  mode === "fetch" ? send(`${to}/spent?copy=${copy}&n=${sent}`).pipe(Effect.ignore) : check;

export const hooks = Accounts.hooks(accounts, {
  onUnlink: (event) =>
    Effect.gen(function* () {
      const plan = yield* Schema.decodeUnknownEffect(HookPlan)(event.account.label);
      const started = Date.now();
      yield* send(`${plan.to}/hook?event=${event.id}&at=entered`);
      yield* Effect.sleep(`${plan.waitMs} millis`);
      let checked = 0;
      while (checked < plan.checks) {
        yield* check;
        checked += 1;
        yield* Effect.sleep("20 millis");
      }
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO unlinked (event, started, ended, checked) VALUES (${event.id}, ${started}, ${Date.now()}, ${checked})`;
      yield* send(`${plan.to}/hook?event=${event.id}&at=done`);
      if (plan.fail) yield* Effect.die(new Error("The ledger refused to forget the account."));
    }).pipe(Effect.orDie),
});

const appFor = (copy: string) =>
  Layer.mergeAll(
    Events,
    Spender.toLayer({
      Spend: ({ payload }) =>
        Effect.gen(function* () {
          if (payload.mode === "fetch")
            yield* send(`${payload.to}/write?copy=${copy}&request=${payload.request}`).pipe(
              Effect.ignore,
            );
          for (let sent = 1; ; sent++) {
            yield* spendOnce(payload.mode, payload.to, copy, sent).pipe(Effect.ignore);
            yield* Effect.sleep("20 millis");
          }
        }),
      Later: ({ payload }) =>
        send(`${payload.to}/later?copy=${copy}&at=${payload.at}`).pipe(Effect.ignore),
    }),
    HttpRouter.add(
      "POST",
      "/start",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const query = new URL(request.url, "http://app.invalid").searchParams;
        const mode = yield* Schema.decodeUnknownEffect(Mode)(query.get("mode"));
        const client = yield* Spender.client;
        yield* client("main").Spend(
          { mode, to: query.get("to") ?? "", request: query.get("request") ?? "" },
          { discard: true },
        );
        return HttpServerResponse.jsonUnsafe({ started: true, copy });
      }).pipe(Effect.orDie),
    ),
    HttpRouter.add(
      "POST",
      "/later",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const query = new URL(request.url, "http://app.invalid").searchParams;
        const client = yield* Spender.client;
        yield* client("later").Later(
          new LaterPayload({ at: Number(query.get("at")), to: query.get("to") ?? "" }),
          { discard: true },
        );
        return HttpServerResponse.jsonUnsafe({ copy });
      }).pipe(Effect.orDie),
    ),
    HttpRouter.add(
      "GET",
      "/hold",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const query = new URL(request.url, "http://app.invalid").searchParams;
        const to = query.get("to") ?? "";
        const most = Number(query.get("spend") ?? "0");
        for (let sent = 0; sent < most; sent++) {
          const reached = yield* send(`${to}/held?copy=${copy}&n=${sent}`).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (!reached) break;
        }
        return HttpServerResponse.stream(
          Stream.concat(
            Stream.make(new TextEncoder().encode(`${copy}\n`)),
            Stream.fromEffect(
              Effect.as(
                Effect.sleep(`${Number(query.get("ms") ?? "60000")} millis`),
                new TextEncoder().encode("ended\n"),
              ),
            ),
          ),
        );
      }),
    ),
    HttpRouter.add(
      "POST",
      "/checks",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const count = Number(new URL(request.url, "http://app.invalid").searchParams.get("count"));
        for (let done = 0; done < count; done++) yield* check;
        return HttpServerResponse.jsonUnsafe({ checked: count, copy });
      }).pipe(Effect.orDie),
    ),
    HttpRouter.add(
      "POST",
      "/emit",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const count = Number(new URL(request.url, "http://app.invalid").searchParams.get("count"));
        for (let n = 1; n <= count; n++) yield* Noted.emit({ n }, { id: `${copy}-${n}` });
        return HttpServerResponse.jsonUnsafe({ emitted: count, copy });
      }).pipe(Effect.orDie),
    ),
    HttpRouter.add(
      "POST",
      "/swallow",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const to = new URL(request.url, "http://app.invalid").searchParams.get("to") ?? "";
        const sent = yield* send(`${to}/swallowed?copy=${copy}`).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        return HttpServerResponse.jsonUnsafe({ sent, copy });
      }),
    ),
    HttpRouter.add(
      "POST",
      "/wake",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const query = new URL(request.url, "http://app.invalid").searchParams;
        const at = Number(query.get("at"));
        const clock = (
          env as { readonly EXECUTOR: { readonly clock: { setWake(at: number): Promise<void> } } }
        ).EXECUTOR.clock;
        yield* Effect.sync(() => {
          clock.setWake(at).catch(() => undefined);
        });
        yield* Effect.sleep(`${Number(query.get("holdMs") ?? "0")} millis`);
        return HttpServerResponse.jsonUnsafe({ copy });
      }),
    ),
    HttpRouter.add(
      "GET",
      "/stream",
      Effect.succeed(
        HttpServerResponse.stream(
          Stream.concat(
            Stream.make(new TextEncoder().encode(`${copy}\n`)),
            Stream.fromEffect(
              Effect.as(Effect.sleep("60 seconds"), new TextEncoder().encode("ended\n")),
            ),
          ),
        ),
      ),
    ),
    HttpRouter.add("GET", "/refused", Effect.die(new Error("Too many subrequests."))),
    HttpRouter.add(
      "GET",
      "/wait",
      Effect.as(Effect.sleep("60 seconds"), HttpServerResponse.text("waited")),
    ),
    HttpRouter.add(
      "GET",
      "/unlinked",
      Effect.flatMap(
        Effect.service(SqlClient.SqlClient),
        (sql) => sql`SELECT event, started, ended, checked FROM unlinked ORDER BY id`,
      ).pipe(
        Effect.map((rows) => HttpServerResponse.jsonUnsafe(rows)),
        Effect.orDie,
      ),
    ),
  );

export const app = Layer.unwrap(Effect.sync(() => appFor(crypto.randomUUID().slice(0, 8))));
