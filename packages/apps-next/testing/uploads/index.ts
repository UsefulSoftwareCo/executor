/**
 * A fixture: uploads through Effect's own multipart parser, downloads through
 * `HttpServerResponse.file`. Neither should hold the file in memory.
 * `/buffered/:name` collects the whole file in memory first, to show what that costs.
 */
import { Http } from "apps";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse, Multipart } from "effect/http";
import { SqlClient } from "effect/sql";

export const http = Http.declare({ firstResponse: "5 minutes" });

const upload = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const fs = yield* FileSystem.FileSystem;
  const sql = yield* SqlClient.SqlClient;
  const form = yield* request.multipart;
  const files = form["file"];
  const file = Array.isArray(files) ? files[0] : undefined;
  if (file === undefined || typeof file === "string" || !Multipart.isPersistedFile(file))
    return HttpServerResponse.text("no file", { status: 400 });
  yield* fs.makeDirectory("/uploads", { recursive: true });
  const target = `/uploads/${file.name}`;
  yield* fs.rename(file.path, target);
  const size = Number((yield* fs.stat(target)).size);
  yield* sql`INSERT OR REPLACE INTO uploads (name, size) VALUES (${file.name}, ${size})`;
  return HttpServerResponse.jsonUnsafe({ name: file.name, size });
}).pipe(Effect.scoped, Effect.orDie);

const download = Effect.gen(function* () {
  const { name } = yield* HttpRouter.params;
  return yield* HttpServerResponse.file(`/uploads/${name}`);
}).pipe(Effect.orDie);

const buffered = Effect.gen(function* () {
  const { name } = yield* HttpRouter.params;
  const fs = yield* FileSystem.FileSystem;
  const chunks = yield* Stream.runCollect(fs.stream(`/uploads/${name}`));
  const whole = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return HttpServerResponse.uint8Array(whole);
}).pipe(Effect.orDie);

const slowJson = Effect.sync(() => {
  const item = JSON.stringify({ text: "x".repeat(1_000) });
  const rest = Array.from({ length: 4_000 }, () => `,${item}`).join("");
  return HttpServerResponse.stream(
    Stream.concat(
      Stream.make(new TextEncoder().encode(`{"items":[${item}`)),
      Stream.fromEffect(
        Effect.as(Effect.sleep("3 seconds"), new TextEncoder().encode(`${rest}]}`)),
      ),
    ),
    { contentType: "application/json" },
  );
});

export const app = Layer.mergeAll(
  HttpRouter.add("POST", "/upload", upload),
  HttpRouter.add("GET", "/files/:name", download),
  HttpRouter.add("GET", "/buffered/:name", buffered),
  HttpRouter.add("GET", "/slow.json", slowJson),
);
