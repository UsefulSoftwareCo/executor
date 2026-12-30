/**
 * A fixture for the stateless runtime: SQL through the host's bridge (values, transactions,
 * savepoints, thousands of statements in one call), a streamed response that uses the database
 * after its headers went out, and a workflow that sleeps on the durable clock.
 */
import { Duration, Effect, Layer, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { Activity, DurableClock, DurableDeferred, Workflow } from "effect/workflow";

class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}

const Nap = Workflow.make("Nap", {
  payload: { id: Schema.String, ms: Schema.Finite },
  idempotencyKey: ({ id }) => id,
});

/** Waits, suspended, until a request answers it: nothing is due while it waits. */
const Held = Workflow.make("Held", {
  payload: { id: Schema.String },
  idempotencyKey: ({ id }) => id,
});

const Answer = DurableDeferred.make("answer", { success: Schema.String });

const step = (run: string, name: string) =>
  Activity.make({
    name,
    execute: Effect.flatMap(
      Effect.service(SqlClient.SqlClient),
      (sql) => sql`INSERT INTO steps (run, step, at) VALUES (${run}, ${name}, ${Date.now()})`,
    ).pipe(Effect.asVoid, Effect.orDie),
  });

const NapLive = Nap.toLayer(({ id, ms }) =>
  Effect.gen(function* () {
    yield* step(id, "before");
    yield* DurableClock.sleep({ name: "nap", duration: Duration.millis(ms) });
    yield* step(id, "after");
  }),
);

const json = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.map((value) => HttpServerResponse.jsonUnsafe(value)),
    Effect.catch((error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: String((error as { message?: unknown }).message ?? error) },
          { status: 409 },
        ),
      ),
    ),
  );

const labels = Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
  Effect.map(sql<{ label: string }>`SELECT label FROM items ORDER BY id`, (rows) =>
    rows.map((row) => row.label),
  ),
);

const insert = (label: string) =>
  Effect.flatMap(
    Effect.service(SqlClient.SqlClient),
    (sql) => sql`INSERT INTO items (label) VALUES (${label})`,
  );

const encoder = new TextEncoder();

const Routes = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    "/items",
    json(
      Effect.gen(function* () {
        const body = (yield* (yield* HttpServerRequest.HttpServerRequest).json) as {
          label: string;
          bytes: Array<number> | null;
          amount: number | null;
        };
        const sql = yield* SqlClient.SqlClient;
        const data = body.bytes === null ? null : new Uint8Array(body.bytes);
        const [row] = yield* sql<{
          id: number;
          label: string;
          data: Uint8Array | null;
          amount: number | null;
        }>`
          INSERT INTO items (label, data, amount) VALUES (${body.label}, ${data}, ${body.amount}) RETURNING id, label, data, amount`;
        const [read] = yield* sql<{
          data: Uint8Array | null;
          kind: string;
        }>`SELECT data, typeof(data) AS kind FROM items WHERE id = ${row!.id}`;
        return {
          label: row!.label,
          amount: row!.amount,
          returned: row!.data === null ? null : [...row!.data],
          read: read!.data === null ? null : [...read!.data],
          isBytes: read!.data === null || read!.data instanceof Uint8Array,
          kind: read!.kind,
        };
      }),
    ),
  ),
  HttpRouter.add("GET", "/items", json(labels)),
  HttpRouter.add(
    "POST",
    "/txn/commit",
    json(
      Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
        sql.withTransaction(Effect.andThen(insert("commit-a"), insert("commit-b"))),
      ).pipe(Effect.andThen(labels)),
    ),
  ),
  HttpRouter.add(
    "POST",
    "/txn/rollback",
    json(
      Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
        sql
          .withTransaction(
            Effect.andThen(insert("rolled-back"), Effect.fail(new Refused({ message: "no" }))),
          )
          .pipe(Effect.catchTag("Refused", () => Effect.void)),
      ).pipe(Effect.andThen(labels)),
    ),
  ),
  HttpRouter.add(
    "POST",
    "/txn/nested",
    json(
      Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
        sql.withTransaction(
          Effect.gen(function* () {
            yield* insert("outer");
            yield* sql
              .withTransaction(
                Effect.andThen(insert("inner-undone"), Effect.fail(new Refused({ message: "no" }))),
              )
              .pipe(Effect.catchTag("Refused", () => Effect.void));
            yield* sql.withTransaction(
              Effect.gen(function* () {
                yield* insert("inner-kept");
                yield* sql
                  .withTransaction(
                    Effect.andThen(
                      insert("deep-undone"),
                      Effect.fail(new Refused({ message: "no" })),
                    ),
                  )
                  .pipe(Effect.catchTag("Refused", () => Effect.void));
              }),
            );
            const failed = yield* Effect.flip(sql`INSERT INTO missing_table VALUES (1)`);
            yield* insert(`after-failed-statement:${failed._tag}`);
          }),
        ),
      ).pipe(Effect.andThen(labels)),
    ),
  ),
  HttpRouter.add(
    "POST",
    "/txn/recover",
    json(
      Effect.flatMap(Effect.service(SqlClient.SqlClient), (sql) =>
        sql.withTransaction(
          Effect.gen(function* () {
            yield* insert("recover-outer");
            yield* Effect.flip(sql`INSERT INTO missing_table VALUES (1)`);
            yield* sql.withTransaction(insert("recover-nested"));
          }),
        ),
      ).pipe(Effect.andThen(labels)),
    ),
  ),
  HttpRouter.add(
    "POST",
    "/hang",
    Effect.never.pipe(
      Effect.onInterrupt(() => Effect.orDie(insert("hang-interrupted"))),
      Effect.as(HttpServerResponse.empty()),
    ),
  ),
  HttpRouter.add(
    "POST",
    "/many",
    json(
      Effect.gen(function* () {
        const url = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://app");
        const n = Number(url.searchParams.get("n") ?? "100");
        const mode = url.searchParams.get("mode") ?? "write";
        const sql = yield* SqlClient.SqlClient;
        const started = Date.now();
        const each = Array.from({ length: n }, (_, i) => i);
        const all =
          mode === "read"
            ? Effect.forEach(each, () => sql`SELECT count(*) AS n FROM steps`, { discard: true })
            : Effect.forEach(
                each,
                (i) =>
                  sql`INSERT INTO steps (run, step, at) VALUES (${"many"}, ${String(i)}, ${0})`,
                { discard: true },
              );
        yield* mode === "txn" ? sql.withTransaction(all) : all;
        const [count] = yield* sql<{
          n: number;
        }>`SELECT count(*) AS n FROM steps WHERE run = 'many'`;
        return { count: count!.n, ms: Date.now() - started };
      }),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/stream",
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return HttpServerResponse.stream(
        Stream.fromIterable([1, 2, 3]).pipe(
          Stream.mapEffect((n) =>
            Effect.gen(function* () {
              yield* Effect.sleep(n === 1 ? 0 : 200);
              yield* sql`INSERT INTO items (label) VALUES (${`streamed-${n}`})`;
              const [row] = yield* sql<{
                n: number;
              }>`SELECT count(*) AS n FROM items WHERE label LIKE 'streamed-%'`;
              return encoder.encode(`chunk ${n} sees ${row!.n}\n`);
            }).pipe(Effect.orDie),
          ),
        ),
        { contentType: "text/plain" },
      );
    }),
  ),
  HttpRouter.add(
    "POST",
    "/nap",
    json(
      Effect.gen(function* () {
        const body = (yield* (yield* HttpServerRequest.HttpServerRequest).json) as {
          id: string;
          ms: number;
        };
        return yield* Nap.execute(body, { discard: true });
      }),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/steps/:run",
    json(
      Effect.gen(function* () {
        const { run } = yield* HttpRouter.params;
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{
          step: string;
          at: number;
        }>`SELECT step, at FROM steps WHERE run = ${run!} ORDER BY id`;
      }),
    ),
  ),
);

const HeldLive = Held.toLayer(({ id }) =>
  Effect.gen(function* () {
    const token = yield* DurableDeferred.token(Answer);
    yield* Activity.make({
      name: "held",
      execute: Effect.flatMap(
        Effect.service(SqlClient.SqlClient),
        (sql) =>
          sql`INSERT INTO steps (run, step, at) VALUES (${id}, ${`token:${token}`}, ${Date.now()})`,
      ).pipe(Effect.asVoid, Effect.orDie),
    });
    const answer = yield* DurableDeferred.await(Answer);
    yield* step(id, `answered:${answer}`);
  }),
);

const Holding = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    "/held",
    json(
      Effect.gen(function* () {
        const body = (yield* (yield* HttpServerRequest.HttpServerRequest).json) as { id: string };
        return yield* Held.execute(body, { discard: true });
      }),
    ),
  ),
  HttpRouter.add(
    "POST",
    "/answer",
    json(
      Effect.gen(function* () {
        const body = (yield* (yield* HttpServerRequest.HttpServerRequest).json) as {
          token: string;
          value: string;
        };
        yield* DurableDeferred.succeed(Answer, {
          token: body.token as DurableDeferred.Token,
          value: body.value,
        });
        return "answered";
      }),
    ),
  ),
);

export const app = Layer.mergeAll(Routes, Holding, NapLive, HeldLive);
