import { Effect, Option, Predicate, Schema, Stream } from "effect";
import { HttpBody, HttpServerResponse } from "effect/http";
import { internalSurfaceTool } from "./surface-tools.ts";

export type JsonRpcId = string | number;
type Result = Readonly<Record<string, unknown>>;
export type ResultRewriter = (result: Result) => Result;

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isJsonRpcId = (value: unknown): value is JsonRpcId =>
  typeof value === "string" || typeof value === "number";

const rewriteObject = (
  message: Readonly<Record<string, unknown>>,
  rewriters: ReadonlyMap<JsonRpcId, ResultRewriter>,
  hiddenNames: ReadonlyMap<JsonRpcId, string>,
): Readonly<Record<string, unknown>> | undefined => {
  const id = message["id"];
  if (!isJsonRpcId(id)) return undefined;
  const rewrite = rewriters.get(id);
  if (rewrite !== undefined && Predicate.isReadonlyObject(message["result"]))
    return { ...message, result: rewrite(message["result"]) };
  const hidden = hiddenNames.get(id);
  if (
    hidden !== undefined &&
    Predicate.isReadonlyObject(message["error"]) &&
    typeof message["error"]["message"] === "string" &&
    message["error"]["message"].includes(internalSurfaceTool)
  )
    return {
      ...message,
      error: {
        ...message["error"],
        message: message["error"]["message"].replaceAll(internalSurfaceTool, hidden),
      },
    };
  return undefined;
};

const rewriteMessage = (
  text: string,
  rewriters: ReadonlyMap<JsonRpcId, ResultRewriter>,
  hiddenNames: ReadonlyMap<JsonRpcId, string>,
): string | undefined => {
  const decoded = decodeJson(text);
  if (Option.isNone(decoded)) return undefined;
  const value = decoded.value;
  if (Array.isArray(value)) {
    let changed = false;
    const mapped = value.map((item) => {
      if (!Predicate.isReadonlyObject(item)) return item;
      const next = rewriteObject(item, rewriters, hiddenNames);
      if (next === undefined) return item;
      changed = true;
      return next;
    });
    return changed ? JSON.stringify(mapped) : undefined;
  }
  if (!Predicate.isReadonlyObject(value)) return undefined;
  const next = rewriteObject(value, rewriters, hiddenNames);
  return next === undefined ? undefined : JSON.stringify(next);
};

const rewriteJsonLines = (
  text: string,
  rewriters: ReadonlyMap<JsonRpcId, ResultRewriter>,
  hiddenNames: ReadonlyMap<JsonRpcId, string>,
) =>
  text
    .split("\n")
    .map((line) =>
      line.trim() === "" ? line : (rewriteMessage(line, rewriters, hiddenNames) ?? line),
    )
    .join("\n");

const rewriteEventLine = (
  line: string,
  rewriters: ReadonlyMap<JsonRpcId, ResultRewriter>,
  hiddenNames: ReadonlyMap<JsonRpcId, string>,
) => {
  if (!line.startsWith("data:")) return line;
  const data = line.slice("data:".length).trimStart();
  const rewritten = rewriteMessage(data, rewriters, hiddenNames);
  return rewritten === undefined ? line : `data: ${rewritten}`;
};

const rewriteEventStream = (
  stream: Stream.Stream<Uint8Array, unknown>,
  rewriters: ReadonlyMap<JsonRpcId, ResultRewriter>,
  hiddenNames: ReadonlyMap<JsonRpcId, string>,
): Stream.Stream<Uint8Array, unknown> =>
  Stream.suspend(() => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const rewrite = (line: string) => rewriteEventLine(line, rewriters, hiddenNames);
    return Stream.concat(
      stream.pipe(Stream.map((chunk): Uint8Array | null => chunk)),
      Stream.succeed<Uint8Array | null>(null),
    ).pipe(
      Stream.mapAccum(
        () => "",
        (pending, chunk): readonly [string, ReadonlyArray<Uint8Array>] => {
          if (chunk === null) {
            const tail = pending + decoder.decode();
            return ["", tail === "" ? [] : [encoder.encode(rewrite(tail))]];
          }
          const text = pending + decoder.decode(chunk, { stream: true });
          const parts = text.split("\n");
          const nextPending = parts.pop() ?? "";
          if (parts.length === 0) return [nextPending, []];
          return [nextPending, [encoder.encode(`${parts.map(rewrite).join("\n")}\n`)]];
        },
      ),
    );
  });

const collectBytes = (stream: Stream.Stream<Uint8Array, unknown>) =>
  Stream.runCollect(stream).pipe(
    Effect.map((chunks) => {
      const parts = [...chunks];
      const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
      let offset = 0;
      for (const part of parts) {
        joined.set(part, offset);
        offset += part.byteLength;
      }
      return joined;
    }),
  );

export const rewriteResponse = (
  response: HttpServerResponse.HttpServerResponse,
  rewriters: ReadonlyMap<JsonRpcId, ResultRewriter>,
  hiddenNames: ReadonlyMap<JsonRpcId, string>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, unknown> => {
  if (rewriters.size === 0 && hiddenNames.size === 0) return Effect.succeed(response);
  const contentType =
    (response.body._tag === "Empty" ? undefined : response.body.contentType) ??
    response.headers["content-type"] ??
    "application/json";
  const events = contentType.split(";")[0]?.trim() === "text/event-stream";
  if (response.body._tag === "Stream") {
    if (events)
      return Effect.succeed(
        HttpServerResponse.setBody(
          response,
          HttpBody.stream(
            rewriteEventStream(response.body.stream, rewriters, hiddenNames),
            contentType,
          ),
        ),
      );
    return collectBytes(response.body.stream).pipe(
      Effect.map((bytes) => {
        const text = new TextDecoder().decode(bytes);
        const rewritten = rewriteJsonLines(text, rewriters, hiddenNames);
        return HttpServerResponse.setBody(
          response,
          HttpBody.uint8Array(new TextEncoder().encode(rewritten), contentType),
        );
      }),
    );
  }
  if (response.body._tag !== "Uint8Array") return Effect.succeed(response);
  const text = new TextDecoder().decode(response.body.body);
  const rewritten = events
    ? text
        .split("\n")
        .map((line) => rewriteEventLine(line, rewriters, hiddenNames))
        .join("\n")
    : rewriteJsonLines(text, rewriters, hiddenNames);
  return Effect.succeed(
    HttpServerResponse.setBody(
      response,
      HttpBody.uint8Array(new TextEncoder().encode(rewritten), contentType),
    ),
  );
};
