import { textParts } from "@executor-js/sdk/core";
import { Effect, Result, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { HttpBody, HttpServerResponse } from "effect/http";
import { CurrentReply, type Beside } from "../contracts/large-replies.ts";

const pieceChars = 256 * 1024;
const markedChars = 100;
const quote = 34;
const afterMark = ":0}".length;
const sentBytes = 65_536;
const abandonedAfter = "10 minutes";

const scalarChars = (value: unknown) => (typeof value === "number" ? 16 : 4);

const charsLeft = (value: unknown, chars: number): number => {
  if (typeof value === "string") return chars - value.length;
  if (typeof value !== "object" || value === null) return chars - scalarChars(value);
  let left = chars;
  if (Array.isArray(value)) {
    for (const item of value) {
      left = charsLeft(item, left - 1);
      if (left < 0) return left;
    }
    return left;
  }
  for (const key in value) {
    left = charsLeft((value as Record<string, unknown>)[key], left - key.length);
    if (left < 0) return left;
  }
  return left;
};

const sizeOf = (value: unknown, large: Set<unknown>): number => {
  if (typeof value === "string") return value.length;
  if (typeof value !== "object" || value === null) return scalarChars(value);
  let size = 0;
  if (Array.isArray(value)) for (const item of value) size += sizeOf(item, large) + 1;
  else
    for (const key in value)
      size += sizeOf((value as Record<string, unknown>)[key], large) + key.length;
  if (size > pieceChars) large.add(value);
  return size;
};

function* escaped(text: string) {
  for (const part of textParts(text)) yield JSON.stringify(part).slice(1, -1);
}

function* textPieces(text: string) {
  yield '"';
  yield* escaped(text);
  yield '"';
}

interface Apart {
  readonly apart: unknown;
}
type IsLarge = (value: unknown) => boolean;

function* itemPieces(items: ReadonlyArray<unknown>, isLarge: IsLarge) {
  yield "[";
  for (let at = 0; at < items.length;) {
    if (at > 0) yield ",";
    if (isLarge(items[at])) {
      yield { apart: items[at++] };
      continue;
    }
    let end = at;
    for (let left = pieceChars; left >= 0 && end < items.length && !isLarge(items[end]); end++)
      left = charsLeft(items[end], left - 1);
    yield JSON.stringify(items.slice(at, end)).slice(1, -1);
    at = end;
  }
  yield "]";
}

function* fieldPieces(fields: Readonly<Record<string, unknown>>, isLarge: IsLarge) {
  let separator = "";
  yield "{";
  for (const key of Object.keys(fields)) {
    const field = fields[key];
    if (field === undefined) continue;
    yield separator;
    yield isLarge(key) ? { apart: key } : JSON.stringify(key);
    yield ":";
    yield isLarge(field) ? { apart: field } : JSON.stringify(field);
    separator = ",";
  }
  yield "}";
}

function* jsonPieces(value: unknown): Generator<string> {
  if (value === null || (typeof value !== "object" && typeof value !== "string"))
    return yield JSON.stringify(value);
  const containers = new Set<unknown>();
  sizeOf(value, containers);
  const isLarge: IsLarge = (part) =>
    typeof part === "string" ? part.length > pieceChars : containers.has(part);
  const piecesOf = ({ apart }: Apart): Iterator<string | Apart, void> => {
    if (typeof apart === "string") return textPieces(apart);
    return Array.isArray(apart)
      ? itemPieces(apart, isLarge)
      : fieldPieces(apart as Readonly<Record<string, unknown>>, isLarge);
  };
  const open = [piecesOf({ apart: value })];
  for (let inner = open.at(-1); inner !== undefined; inner = open.at(-1)) {
    const next = inner.next();
    if (next.done === true) open.pop();
    else if (typeof next.value === "string") yield next.value;
    else open.push(piecesOf(next.value));
  }
}

// external: the MCP library decodes the data of an image, a sound or a resource and encodes it again.
function* base64Pieces(text: string) {
  const data = text.replaceAll(/[\r\n]/gu, "");
  yield '"';
  for (let at = 0; at < data.length; at += pieceChars)
    yield Base64.encode(Result.getOrThrow(Base64.decode(data.slice(at, at + pieceChars))));
  yield '"';
}

const isRecord = (value: unknown): value is Beside =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function* together(pieces: Iterable<string>) {
  let text = "";
  for (const piece of pieces) {
    text += piece;
    if (text.length < pieceChars) continue;
    yield text;
    text = "";
  }
  yield text;
}

function* cut(bytes: Uint8Array) {
  for (let at = 0; at < bytes.length; at += sentBytes) yield bytes.slice(at, at + sentBytes);
}

function* jsonTextPieces(value: unknown) {
  yield '"';
  for (const piece of together(jsonPieces(value))) yield* escaped(piece);
  yield '"';
}

const indexOf = (bytes: Uint8Array, wanted: Uint8Array, from: number) => {
  for (let at = bytes.indexOf(quote, from); at >= 0; at = bytes.indexOf(quote, at + 1))
    if (wanted.every((byte, index) => bytes[at + index] === byte)) return at;
  return -1;
};

const makeReply = (largeChars: number) => {
  const mark = crypto.randomUUID().replaceAll("-", "");
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const start = encoder.encode(`"${mark}`);
  const apart: Array<{ readonly pieces: () => Iterable<string>; readonly around: number }> = [];
  const state: { moves: number; givenUp: boolean; sending: Iterator<Uint8Array> | undefined } = {
    moves: 0,
    givenUp: false,
    sending: undefined,
  };
  // external: the MCP library accepts a mark as base64 and keeps it as it is, because it has 40 hexadecimal characters.
  const later = (pieces: () => Iterable<string>, around = 0) =>
    mark + String(apart.push({ pieces, around }) - 1).padStart(8, "0");
  // external: MCP versions before 2026-07-28 drop a `structuredContent` that is not an object.
  const valueLater = (value: unknown) => {
    const pieces = () => jsonPieces(value);
    return typeof value === "string" ? later(pieces) : { [later(pieces, 1)]: 0 };
  };
  const partLater = (name: string, part: unknown): unknown => {
    // external: the MCP library writes an entry of its own into a result's `_meta`.
    if (name === "_meta" && isRecord(part))
      return Object.fromEntries(
        Object.entries(part).map(([entry, item]) => [
          entry,
          charsLeft(item, markedChars) < 0 ? valueLater(item) : item,
        ]),
      );
    if (Array.isArray(part)) return part.map((item) => partLater("", item));
    if (isRecord(part)) return besideLater(part);
    if (typeof part !== "string" || part.length < markedChars) return part;
    return later(() =>
      name === "data" || name === "blob" ? base64Pieces(part) : textPieces(part),
    );
  };
  const besideLater = (part: Beside): Beside =>
    isRecord(part)
      ? Object.fromEntries(
          Object.entries(part).map(([name, field]) => [name, partLater(name, field)]),
        )
      : part;
  function* filled(bytes: Uint8Array) {
    let from = 0;
    for (let at = indexOf(bytes, start, 0); at >= 0; at = indexOf(bytes, start, from)) {
      const named = at + start.length;
      const end = bytes.indexOf(quote, named);
      const { pieces, around } = apart[Number(decoder.decode(bytes.subarray(named, end)))]!;
      yield* cut(bytes.subarray(from, at - around));
      for (const piece of together(pieces())) yield* cut(encoder.encode(piece));
      from = end + 1 + around * afterMark;
    }
    yield* cut(bytes.subarray(from));
  }
  const sending = () => {
    const next = () => {
      state.moves += 1;
      if (state.sending === undefined) throw new Error("The client stopped taking this reply.");
      return state.sending.next();
    };
    return Stream.fromIterable({ [Symbol.iterator]: () => ({ next }) }, { chunkSize: 1 });
  };
  const isSmall = () => apart.length === 0 && !state.givenUp;
  const taken = (part: Uint8Array) => {
    if (isSmall()) return Stream.succeed(part);
    if (!state.givenUp) state.sending = filled(part);
    return sending();
  };
  // external: nothing tells a server that a connected client has stopped reading for good.
  const giveUpWhenAbandoned: Effect.Effect<void> = Effect.suspend(() => {
    const before = state.moves;
    return Effect.delay(
      Effect.suspend(() => {
        if (apart.length === 0 || state.moves !== before) return giveUpWhenAbandoned;
        state.givenUp = true;
        state.sending = undefined;
        apart.length = 0;
        return Effect.void;
      }),
      abandonedAfter,
    );
  });
  return {
    giveUpWhenAbandoned,
    keep: (value: unknown, beside: ReadonlyArray<Beside>) => {
      if (charsLeft(beside, charsLeft(value, largeChars)) >= 0) return undefined;
      state.moves += 1;
      return {
        text: later(() => jsonTextPieces(value)),
        value: valueLater(value),
        beside: beside.map(besideLater),
      };
    },
    write: (response: HttpServerResponse.HttpServerResponse) => {
      const { body } = response;
      if (body instanceof HttpBody.Stream)
        return HttpServerResponse.setBody(
          response,
          HttpBody.stream(Stream.flatMap(body.stream, taken), body.contentType),
        );
      if (!(body instanceof HttpBody.Uint8Array) || isSmall()) return response;
      return HttpServerResponse.setBody(
        response,
        HttpBody.stream(taken(body.body), body.contentType),
      );
    },
  };
};

export const writtenInPieces = <E, R>(
  answered: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  largeChars: number,
) =>
  Effect.gen(function* () {
    const reply = makeReply(largeChars);
    yield* Effect.forkScoped(reply.giveUpWhenAbandoned);
    return reply.write(yield* Effect.provideService(answered, CurrentReply, reply.keep));
  });
