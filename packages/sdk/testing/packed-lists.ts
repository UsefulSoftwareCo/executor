import { Effect } from "effect";
import { evaluatedDeclarations } from "../src/implementation/evaluated-declarations.ts";
import { ListingAdmission, savedListingBytes } from "../src/implementation/listing-room.ts";
import { collect } from "./listing-memory.ts";
import { gunzipText, gzippedBytes, gzipText } from "../src/implementation/packed-text.ts";

export const savedListReads = (input: {
  readonly text: string;
  readonly repeat: number;
  readonly room: "now" | "later" | "unwanted";
}) =>
  Effect.gen(function* () {
    const json = JSON.stringify([input.text, "é", "x"].join("").repeat(input.repeat));
    const packed = yield* gzipText(json);
    const asked: Array<number> = [];
    let reads = 0;
    let keptWhileWaiting = false;
    const given: Array<WeakRef<Uint8Array>> = [];
    const entries = evaluatedDeclarations(() =>
      Effect.sync(() => {
        reads += 1;
        const body = Uint8Array.from(packed);
        given.push(new WeakRef(body));
        return { at: 5, body };
      }),
    );
    const found = yield* entries.get("app_one", "key").pipe(
      Effect.provideService(ListingAdmission, ({ bytes, wait }) =>
        Effect.gen(function* () {
          asked.push(bytes);
          if (input.room === "unwanted") return "unwanted";
          if (input.room === "now") return "admitted";
          if (wait === false) return "later";
          yield* collect;
          keptWhileWaiting = given.some((body) => body.deref() !== undefined);
          return "admitted";
        }),
      ),
    );
    return {
      asked,
      expected: savedListingBytes(new TextEncoder().encode(json).byteLength),
      reads,
      keptWhileWaiting,
      same: found?.json === json,
    };
  });

export const packedText = (input: {
  readonly text: string;
  readonly before: number;
  readonly repeat: number;
}) =>
  Effect.gen(function* () {
    const around = "x".repeat(256 * 1024 - 3 + input.before);
    const text = JSON.stringify(`${around}${input.text}`.repeat(input.repeat));
    const packed = yield* gzipText(text);
    return {
      same: (yield* gunzipText(packed)) === text,
      bytes: gzippedBytes(packed),
      expectedBytes: new TextEncoder().encode(text).byteLength,
    };
  });
