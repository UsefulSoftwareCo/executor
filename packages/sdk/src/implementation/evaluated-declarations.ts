import { Clock, Effect, Schema } from "effect";
import {
  EvaluatedChanged,
  EvaluatedEntry,
  EvaluatedWritten,
  evaluatedLimits,
  type EvaluatedCommand,
  type EvaluatedSupervisor,
} from "@executor-js/app-data/evaluated";
import type { DurableDeclarations } from "../contracts/declarations.ts";
import { ListingAdmission, savedListingBytes } from "./listing-room.ts";
import { gunzipText, gzippedBytes } from "./packed-text.ts";

class CompressionFailed extends Schema.TaggedError<CompressionFailed>()("CompressionFailed", {}) {}

const readMillis = 2_000;

const transform = (body: BodyInit, stream: CompressionStream | DecompressionStream) =>
  Effect.tryPromise({
    try: () => new Response(new Response(body).body?.pipeThrough(stream)).arrayBuffer(),
    catch: () => new CompressionFailed(),
  });

const timed = <A, E, R>(attribute: string, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const from = yield* Clock.currentTimeMillis;
    const value = yield* effect;
    yield* Effect.annotateCurrentSpan(attribute, (yield* Clock.currentTimeMillis) - from);
    return value;
  });

const annotateSupervisor = (supervisor: EvaluatedSupervisor | undefined) =>
  supervisor === undefined
    ? Effect.void
    : Effect.annotateCurrentSpan({
        "storage.evaluated.supervisor.woke": supervisor.woke,
        "storage.evaluated.supervisor.instance_ms": supervisor.instanceMs,
        "storage.evaluated.supervisor.isolate_ms": supervisor.isolateMs,
      });

export const evaluatedDeclarations = <E>(
  send: (app: string, command: EvaluatedCommand) => Effect.Effect<unknown, E>,
): DurableDeclarations => ({
  get: (app, key) =>
    Effect.gen(function* () {
      const read = Effect.gen(function* () {
        const reply = yield* timed(
          "storage.evaluated.rpc_ms",
          send(app, { operation: "read", key }).pipe(Effect.timeout(readMillis)),
        );
        const entry = yield* Schema.decodeUnknownEffect(EvaluatedEntry)(reply);
        const found = entry !== null && "body" in entry;
        yield* Effect.annotateCurrentSpan("storage.evaluated.found", found);
        if (entry !== null) yield* annotateSupervisor(entry.supervisor);
        if (!found) return undefined;
        yield* Effect.annotateCurrentSpan("storage.evaluated.bytes", entry.body.byteLength);
        return { at: entry.at, body: entry.body };
      });
      const admit = yield* ListingAdmission;
      let entry = yield* read;
      if (entry !== undefined && admit !== undefined) {
        const load = { bytes: savedListingBytes(gzippedBytes(entry.body)), at: entry.at };
        const now = yield* admit({ ...load, wait: false });
        if (now === "unwanted") return undefined;
        if (now === "later") {
          entry = undefined;
          if ((yield* admit(load)) !== "admitted") return undefined;
          entry = yield* read;
        }
      }
      if (entry === undefined) return undefined;
      const text = yield* gunzipText(entry.body);
      yield* Effect.annotateCurrentSpan("storage.evaluated.chars", text.length);
      return { at: entry.at, json: text };
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Evaluated result read failed", error).pipe(Effect.as(undefined)),
      ),
      Effect.withSpan("storage.evaluated.read", { attributes: { "executor.app.id": app } }),
    ),
  changed: (app) =>
    Effect.gen(function* () {
      const reply = yield* timed("storage.evaluated.rpc_ms", send(app, { operation: "changed" }));
      const found = Schema.decodeUnknownOption(EvaluatedChanged)(reply);
      if (found._tag === "None") return undefined;
      yield* annotateSupervisor(found.value.supervisor);
      yield* Effect.annotateCurrentSpan("storage.evaluated.changed", found.value.changed ?? 0);
      return found.value.changed ?? undefined;
    }).pipe(
      Effect.timeout(readMillis),
      Effect.catch((error) =>
        Effect.logWarning("App cache change read failed", error).pipe(Effect.as(undefined)),
      ),
      Effect.withSpan("storage.evaluated.changed", { attributes: { "executor.app.id": app } }),
    ),
  set: (app, key, entry) =>
    Effect.gen(function* () {
      const body = new Uint8Array(yield* transform(entry.json, new CompressionStream("gzip")));
      yield* Effect.annotateCurrentSpan("storage.evaluated.bytes", body.byteLength);
      if (body.byteLength > evaluatedLimits.entryBytes) return;
      const reply = yield* timed(
        "storage.evaluated.rpc_ms",
        send(app, { operation: "write", key, at: entry.at, until: entry.until, body }),
      );
      const written = Schema.decodeUnknownOption(EvaluatedWritten)(reply);
      if (written._tag === "Some") {
        yield* Effect.annotateCurrentSpan("storage.evaluated.kept", written.value.kept);
        yield* annotateSupervisor(written.value.supervisor);
      }
    }).pipe(
      Effect.catch((error) => Effect.logWarning("Evaluated result was not kept", error)),
      Effect.withSpan("storage.evaluated.write", { attributes: { "executor.app.id": app } }),
    ),
});
